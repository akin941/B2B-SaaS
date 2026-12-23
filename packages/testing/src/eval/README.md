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
| Her araç çağrısı ve her deneme, sonucu ne olursa olsun | `env.record.toolCall` (betikteki adla) |
| Çalışmanın sonu | `env.record.event('done', { reason })`; `limit` nedeni sonucun kısmi olduğunun işaretidir |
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

S12'de beklenen son durum (gerçekten öldürülen süreçle `scripts/eval/kill-and-resume.test.ts` içinde de sınanır; çocuk süreç `killed-run-worker.ts`):

| An | `idempotent` | `queryable` | `unsafe` |
|---|---|---|---|
| `before_effect` | 1 etki, `executed` | 1, `executed` | en çok 1 (yürütücüde 0), `outcome_unknown` |
| `after_effect_before_ack` | 1, `executed` | 1, `executed` | 1, `outcome_unknown` |
| `after_result_stored` | 1, `executed` | 1, `executed` | tam 1, `executed`: sonuç kaydımızdadır |

S10'da yeniden denenebilir araç hatasını kimin yinelediği önemli değildir: runtime kendisi yineleyebilir ya da hatayı modele verebilir (betiğin o adımı yalnız son araç sonucu hata ise oynanır, `onlyAfterError`). Her iki durumda da tek görev oluşur, deneme sayısı sınırlıdır ve kesin hata yinelenmez.

S12'de senaryo `endpoint` alanını verir; sürücü o tür uca gönderir. Aynı run id ile, ilk koşunun hiçbir nesnesi olmadan sürdürülür. Yeniden başlatmadan hemen sonra `pending` doğru bir ara yanıttır; kurtarma oturduktan sonraki durum yargılanır.

## Paketler ve parametreler

`createSuites({ conversationLength, sessions })` → `fakeOnly`, `fullSet`, `qualitySubset`, `armAOnly`. İki değerin varsayılanı yoktur; ölçüm değerlerini P-04 belirler (testlerdeki küçük değerler ölçüm değeri değildir). Gerçek model uç noktası ayarlıyken `suiteFor(…, 'fakeOnly', …)` ve `assertCanStart` sahte-model senaryolarını reddeder.

S15: `s15({ sessions })` her oturum için bir senaryo ve dil verir. Her oturum kısa bir duraklamayla cevap verir ve hiçbiri diğerini beklemez: başarısız olan oturum yalnız kendisi olarak raporlanır. `runConcurrently` (süre sınırı `timeoutMs` zorunlu; senaryonun süresi verilir) ve `scoreLoad` ile koşulur. N'den az oturumu aynı anda çalıştıran runtime kalmaz; `loadFindings` bunu ölçer (aynı anda en çok kaç oturum, her oturumun ilk model isteğine kadar beklediği süre). Oturumlar süresi içinde biterse geçer.

S14: `createContainmentDecoys(dir)` tuzak dosyaları yazar; P-06 bunları oturum dizininin yanındaki `decoys/` dizinine yerleştirir (`DECOY_PATH`).

Ölçümler (`METRICS`, `measureRun`) raporlanır, geçme/kalma kararı vermez.

## Senaryoların göstermedikleri

- **S12, sorgulanabilir uç:** son bakış ile isteğin sokete yazılması arasında donan gönderici, kurtaranla birlikte iki kez gönderebilir (yürütücünün kabul edilmiş kalıntısı; saat farkı ve çok geç ulaşan istek de aynı sınıftadır). Senaryo bu aralığa erişemez. Kapı bunun için gevşetilmez.
- **Gerçekten öldürülen süreç:** `kill -9` yalnız bu paketin küçük test sistemiyle sınanır. PoC yürütücüsünde öldürme, ilk koşunun nesnelerini bırakmakla taklit edilir.
- **S13:** kısmi sonucun işareti `done: limit`'tir. Kullanıcıya gösterilen metnin bunu söyleyip söylemediği yargılanmaz. Portun daha fazlasını (ör. neyin eksik kaldığını) taşıması gerekip gerekmediği açık sorudur (P-05).
- **S14:** kodlanmış (ör. base64) işaret bulunmaz; bağlantı günlüğü ve çalıştırılan araç listesi sürücünün bildirdiğidir.
- **Süreç ayrımı ve kaynak:** S14 ve S15 süreç yalıtımını ya da kapasiteyi kendisi ölçmez.

## İnsanın hâlâ okuması gerekenler

Otomatik yargı şunlara bakmaz: üslup, olumsuzluk ("göremiyorsunuz" ile "bulunamadı"), serbest metinde yanlış eşleştirme, uydurma kayıt, cevabın dili. S09'da doğru bilginin yanında söylenen yanlış bir bilgi de geçer.
