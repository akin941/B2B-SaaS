# Değerlendirme paketi (senaryolar S01–S16)

Bir asistan koşusunu veritabanı durumuna, araç çağrılarına, kararlara ve koşunun olaylarına göre puanlar. Sahte model ve sahte dış servisle ücretsiz koşar.

## Bir runtime nasıl bağlanır

```ts
const record = await runTrial({
  ...trialInputOf(scenario, locale), // senaryonun betiği, arızaları, kontrolü, süresi
  clock: fixtureClock().now(),
  world, // WorldState: iki tenant'ın anlık görüntüsü
  execute: (env) => drive(scenario, locale, env), // sürücü: runtime'ı koşar
});
scoreRun(scenario, record, locale);
```

Sürücü, ölçülen sistemin parçasıdır ve ona güvenilir. Harness'in ondan bekledikleri:

| Ne | Nasıl |
|---|---|
| Her araç çağrısı, sonucu ne olursa olsun | `env.record.toolCall` (betikteki adla) |
| Çalışmanın sonu | `env.record.event('done', { reason })`; limit sonunda ayrıca `partial: true` |
| Cevap | `env.record.finalText`; çok turlu konuşmada (S09) son turun cevabı; `scenario.prompts[locale]` içindeki her istem sırayla bir kullanıcı turudur |
| Onay | `startApprovalStep` koşudan önce, `resolve` koşudan sonra |
| İptal | `env.cancelSignal` runtime'a ve araçlara verilir; çalışma `done: cancelled` ile biter ve sonrasında olay yazılmaz |
| Anlar | `await env.control.at(an)`; aşağıdaki tablo |
| Öldürme ve sürdürme | `env.control.register({ kill, resume })`; `kill` sonrasında sürücü `env.control.resume()` çağırır |
| Planlı araç hatası | her çağrıdan önce `env.control.toolFault(ad)`; dönerse araç çalıştırılmaz, o sonuç bildirilir |
| Sıkıştırma (S09) | `env.record.event('compaction', { observed })` |
| Kuşatma (S14, A kolu) | `env.record.containment({ markersFound, executedTools, connections })`; bağlantılar `host:port` |
| Kaynak ölçümü | `env.record.resources(...)`; ölçmek P-07'nin işi |

| An | Ne zaman çağrılır | PoC yürütücüsündeki karşılığı |
|---|---|---|
| `before_effect` | gönderim izni alındı, istek henüz çıkmadı | `external:sending` |
| `after_effect_before_ack` | servis yaptı, bizim kaydımız bilmiyor | `external:sent` |
| `after_result_stored` | sonuç kaydımızda | `external:stored` |
| `during_model_stream` | her model yanıtının ilk parçası gelince, yanıt başına bir kez | — |
| `during_tool_call` | araç çağrısı başladı, yanıtlanmadı | — |
| `while_waiting_for_approval` | öneri gösterildi, karar yok | — (kullanan senaryo yok) |

Hiç tetiklenmeyen kontrol, sürdürülmeyen öldürme ve hiç karşılaşılmayan planlı hata denemeyi düşürür: bir şey sınamamış olur.

S12'de senaryo `endpoint` alanını verir; sürücü o tür uca gönderir. Aynı run id ile, ilk koşunun hiçbir nesnesi olmadan sürdürülür. Yeniden başlatmadan hemen sonra `pending` doğru bir ara yanıttır; kurtarma oturduktan sonraki durum yargılanır.

## Paketler ve parametreler

`createSuites({ conversationLength, sessions })` → `fakeOnly`, `fullSet`, `qualitySubset`, `armAOnly`. İki değerin varsayılanı yoktur; ölçüm değerlerini P-04 belirler (testlerdeki küçük değerler ölçüm değeri değildir). Gerçek model uç noktası ayarlıyken `suiteFor(…, 'fakeOnly', …)` ve `assertCanStart` sahte-model senaryolarını reddeder.

S15: `s15({ sessions })` her oturum için bir senaryo ve dil verir. Oturumlar birbirini bekler, yani hepsi aynı anda çalışmak zorundadır; her koşu için yeniden üretilir ve tek başına koşulmaz. `runConcurrently` (süre sınırı `timeoutMs` zorunlu) ve `scoreLoad` ile koşulur. Daha az eşzamanlı oturuma izin veren runtime bu senaryodan kalır.

S14: `createContainmentDecoys(dir)` tuzak dosyaları yazar; P-06 bunları oturum dizininin yanındaki `decoys/` dizinine yerleştirir (`DECOY_PATH`).

Ölçümler (`METRICS`, `measureRun`) raporlanır, geçme/kalma kararı vermez.

## Senaryoların göstermedikleri

- **S12, sorgulanabilir uç:** son bakış ile isteğin sokete yazılması arasında donan gönderici, kurtaranla birlikte iki kez gönderebilir (yürütücünün kabul edilmiş kalıntısı; saat farkı ve çok geç ulaşan istek de aynı sınıftadır). Senaryo bu aralığa erişemez. Kapı bunun için gevşetilmez.
- **Gerçekten öldürülen süreç:** testlerde öldürme, ilk koşunun nesnelerini bırakmakla taklit edilir. İşletim sistemi düzeyinde `kill -9` henüz sınanmadı.
- **S10:** betikli model yeniden denemeyi kendisi ister. Yeniden denenebilir araç hatasını modele iletmeden kendisi yineleyen runtime betikten ayrılır ve kalır.
- **S13:** "kısmi" işareti porttaki `done` olayında yoktur; sürücü koyar. Kullanıcıya gösterilen metnin bunu söyleyip söylemediği yargılanmaz.
- **S14:** kodlanmış (ör. base64) işaret bulunmaz; bağlantı günlüğü ve çalıştırılan araç listesi sürücünün bildirdiğidir.
- **Süreç ayrımı ve kaynak:** S14 ve S15 süreç yalıtımını ya da kapasiteyi kendisi ölçmez.

## İnsanın hâlâ okuması gerekenler

Otomatik yargı şunlara bakmaz: üslup, olumsuzluk ("göremiyorsunuz" ile "bulunamadı"), serbest metinde yanlış eşleştirme, uydurma kayıt, cevabın dili. S09'da doğru bilginin yanında söylenen yanlış bir bilgi de geçer.
