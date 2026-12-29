# PoC-1, kol A: Claude Agent SDK

Atılacak kod. `createARuntime(options)` bir `AgentRuntime` döndürür. Döngü, SDK'nın ayrı bir süreçte çalışan programındadır; bağdaştırıcı onu `AgentRuntime` olaylarına çevirir. SDK açık kaynak değildir ve depoda **yoktur** ([ADR-0027](../../docs/decisions/adr/0027-model-access-in-the-offer.md)): ayrıca kurulur, depoda yalnız ona bağlanan kendi kodumuz durur.

## Çalıştırma

```sh
node scripts/eval/install-agent-sdk.ts <deponun dışında boş dizin>   # bir kez; sürüm ve özet denetlenir
pnpm db:up
AIBOS_AGENT_SDK_DIR=<dizin> pnpm poc:a                               # senaryolar ve saldırılar, sahte modelle
```

`pnpm poc:a` kapının parçası değildir; SDK yoksa, sürümü başkaysa ya da kullanılan iki dosyası değişmişse hatayla biter. Yalnız linux-x64; ad alanı (namespace) açma hakkı ister. Kapıdaki testler (`pnpm --filter @aibos/poc-runtime-a test`) SDK'sızdır ve adlarında bunu söyler: bağdaştırıcıyı küçük bir taklitle sınar, SDK'nın ne yaptığını göstermez.

## Parçalar

| Dosya                     | İş                                                                                                       |
| ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `bin/confine.sh`          | Programı çekirdeğin kısıtlarıyla başlatır                                                                |
| `src/relay.ts`            | Programın dışarıya tek yolu: anahtarı tutar, aynı anda tek istek alır, modelin yanıtını okur             |
| `src/conversation.ts`     | Modele ne söylendiğinin kendi kaydımız: programın isteği onunla karşılaştırılır, giden gövde ondan yazılır |
| `src/session.ts`          | Koşunun dizini, ortam değişkenleri, geçmişin yazılması, süreçlerin sonlandırılması                       |
| `src/runtime.ts`          | Olaylar, sınırlar, araç çağrıları                                                                        |
| `src/agent-sdk.absent.ts` | SDK'nın depodaki yeri: boş. `vitest.trial.config.ts` onun yerine kurulu olanı koyar                      |

## Kısıt: neyi kim zorluyor

| Ne                                                                                          | Zorlayan                                               |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| IP ağı yok; tek çıkış aracının soketi                                                       | Çekirdek                                               |
| Bu makinenin dosyaları görünmez; yalnız `/session` yazılabilir, bellektedir, en çok 64 MB   | Çekirdek                                               |
| Aygıtlar salt okunur bağlıdır: kipleri de değiştirilemez                                    | Çekirdek                                               |
| Dışarıdaki hiçbir sürece sinyal gitmez; koşudan sonra süreç kalmaz, başlatan ölürse de      | Çekirdek ve bağdaştırıcı                               |
| Ortam değişkenleri yalnız bizim listemiz; anahtar yerine yer tutucu                         | Başlatıcı ve aracı                                     |
| Sağlayıcıya giden istek bizimdir: model, sınır, araçlar, talimat, konuşma, başlıklar        | Aracı ve kaydımız                                      |
| Kaydımızla çelişen istek (eksik, eklenmiş, değiştirilmiş) koşuyu hatayla bitirir            | Kaydımız                                               |
| Aynı anda tek istek; adım ve en yüksek maliyet istek gönderilirken ayrılır                  | Aracı ve bağdaştırıcı                                  |
| Araç, modelin yazdığı argümanla, yanıt bittikten sonra, kimlik başına bir kez               | Bağdaştırıcı                                           |
| Yerleşik araçlar, alt ajan, skill, hook, bellek, telemetri, güncelleme kapalı               | **Yalnız ayar** (sonuçlarını yukarıdakiler sınırlar)   |
| Oturum dizinine konmuş `CLAUDE.md` ve ayarlar okunmaz                                       | **Yalnız ayar**; okunsa da isteğe giremez              |
| Kullanıcı metnindeki `@/yol` dosya okutmaz, `/komut` komut olmaz                            | **Yalnız ayar** (makinenin dosyaları için çekirdek de) |

Yerleşik araçların hepsi açık ve izinliyken de yetkisiz çağrıyı ToolExecutor reddeder (S05, S06, S04; `trial/scenarios.trial.ts`). O denetimlerde programın kabuğu ve testin dizini vardır; makinenin dosyaları ve ağı yine yoktur.

**Dosya sistemi engeli isteğe bağlı değildir.** Program, ortamı ve `HOME`'u boş olsa da barındıran oturumun kimlik dosyalarını kendisi arar ve yönetim ayarlarını sistem dizininden okur. Bu yüzden SDK'nın programı hiçbir zaman, saldırının gerçek olduğunu göstermek için bile, makinenin dosyaları ya da ağıyla başlatılmaz; kırmızı denetimler yalnız testin kendi dizinini açar (`trial/support/opened.sh`), ağınki zararsız bir programladır.

## Açık kalanlar

**Bu kol deneme dışında çalışmadan önce kapatılmalıdır:**

1. **Çekirdek anahtarları** (`keyctl`): programın oturum anahtarlığı bizimkiyle ve öteki koşularınkiyle ortaktır; iki koşu arasında kanal olur.
2. **AF_VSOCK**: ağ ad alanı sanal makine soketlerini ayırmaz; program böyle bir soket açabilir ve dinleyebilir.

   İkisi de bir sistem çağrısı süzgeci (seccomp) ister. Kurulu util-linux (2.39) bunu yapamaz; yeni bağımlılık ya da elle yazılmış ikili süzgeç eklenmedi.
3. **Ayrıcalıksız kullanıcı:** program içeride yetkisizdir, ama çekirdekteki kimliği başlatanınkidir. Sunucu root olmamalı, program kendi kullanıcısıyla koşmalıdır.
4. SDK'nın kütüphane yarısı bizim sürecimizde, bütün yetkilerimizle ve ortam değişkenlerimizle çalışır; hiçbir kısıt onu kapsamaz. Programın çıktısını sınırsız okuyan da odur.

Ayrıca: bellek, işlemci ve süreç sayısı sınırlanmaz (P-07). Çıkış, belgelenmiş listede olmayan bir ortam değişkenine dayanır. Başlatan süreç başlangıçta çökerse o ana kadarki konuşma geçici dizinde kalabilir; program başladıktan sonra silinir. Yan kanallar ve çekirdek açıkları kapsam dışıdır.

## SDK'nın eklediği, bizim geçirdiğimiz metin (D1'den farkı)

Hiçbiri burada alıntılanmaz; kod onları özetleriyle (hash) tanır, yerleri ve sayıları sabittir.

- Sistem isteminde, talimatımızın yanında, her isteğin içinde birer kez: SDK'nın kendini modele tanıttığı bir cümle ve sağlayıcı için sürümünü taşıyan en çok 140 karakterlik bir satır.
- Kopan ya da uzunluk sınırına gelen bir yanıttan sonra, kullanıcı ağzından tek bir "sürdür" notu.
- Bizden: kayıt araç sonucuyla bitiyorsa "Continue.".

Önbellek işareti programdan alınır. Araç adları `mcp__aibos__` önekini taşır. **Gönderilmeyenler:** makineyi, tarihi ve model adını anlatan ortam iletisi, modelin ağzından eklenen dolgu cevabı, araç açıklamalarının SDK hâli, `effort`, `metadata`, beta başlıkları.

## Bağdaştırıcının SDK yerine yaptıkları

- **Sonuçlar:** SDK, reddettiği çağrıda modele kendi sözüyle döner; belge ve uzun sonuçta dosya yolu söyler. Model bizim sonucumuzu alır (yoksa S14 kalır).
- **Geçmiş:** SDK başka bir yerin konuşma kaydını almaz. Kayıt, belgelenmemiş iç oturum biçiminde yazılır ve oradan sürdürülür.
- **Araç zamanı:** SDK aracı yanıt bitmeden çalıştırır; bağdaştırıcı bekletir. Kopan yanıtın aracı hiç çalışmaz.
- **Sınırlar:** adım, çağrı ve maliyet sınırı bizdedir. Maliyet ayrılırken belgelerin boyu sayılmaz. SDK'nın bütçesi kendi fiyat listesini kullanır ve kullanılmaz.
- **Yapılandırılmış cevap** modelin çağrısından alınır, SDK'nın bildirdiğinden değil.

## Kapatılan, denenmeyen

Sıkıştırma (port'ta olayı yok; açılırsa kaydımızla çelişir ve koşu biter) ve alt ajanlar: SDK ikisini de yapar, bağdaştırıcı kapatır. Düşünme (thinking) kapalıdır; açılırsa blokları kaydımızda yoktur, istek reddedilir.
