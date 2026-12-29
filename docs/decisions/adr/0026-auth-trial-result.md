# ADR-0026 — Auth denemesinin sonucu: Better Auth, kendi veritabanı bağdaştırıcımızla

- Durum: Accepted (owner, 2026-12-29)
- Tarih: 2026-12-23
- Karar veren: owner; öneri uygulayıcının, ara kararlar koordinatörün
- İlgili: D-067, D-026, D-066, [ADR-0014](0014-auth-behind-port-better-auth.md), [ADR-0025](0025-pre-login-database-role.md), [SECURITY_ARCHITECTURE](../../security/SECURITY_ARCHITECTURE.md) §2, [PROOF_OF_CONCEPT_PLAN](../../research/PROOF_OF_CONCEPT_PLAN.md) PoC-10

## Bağlam

ADR-0014, Better Auth seçiminin M1'in başında kısa bir denemeyle doğrulanmasını ister. Soru: kütüphane, veritabanına ikinci bir yol açmadan, rol ve tenant taşımadan ve kabul edilebilir bir güvenlik geçmişiyle "bu kişi kim" sorusunu cevaplayabilir mi?

## Karar

**Kabul.** `better-auth` 1.7.31 yalnız e-posta ve parola ile, `AuthPort`'un arkasında kullanılır. İncelenen kaynaklarda bu sürümü etkileyen açık bir advisory bulunmadı; GitHub'ın kendi advisory listesine bu makineden ulaşılamadı ([doğrulanamayanlar](#doğrulanamayanlar)).

1. **Port** (`packages/identity/src/auth-port.ts`) kütüphanenin hiçbir tipini taşımaz. Kütüphaneyi yalnız `packages/identity/src/better-auth/` içe aktarır (sınır kuralı `auth-library-restricted`); o klasör de yalnız beş girişini kullanabilir: veritabanı açan veya migration yapan giriş yasaktır (`auth-library-entries`). Bağdaştırıcı ayrı bir giriştir (`@aibos/identity/better-auth`) ve yalnız `apps/server` kullanabilir.
2. **Veritabanına tek yol giriş öncesi kapıdır.** Kütüphaneye havuz, bağlantı metni veya Kysely nesnesi verilmez; bağdaştırıcı arayüzünü biz yazdık. Her işlem Kysely ile kurulan tek deyimdir ve kendi `withAuthTx` transaction'ında çalışır. Bilinmeyen tablo, sütun, operatör ve koşulsuz değişiklik reddedilir; değer olarak yalnız metin, mantıksal değer, sonlu sayı ve tarih kabul edilir (Kysely bir fonksiyonu SQL ifadesine, bir diziyi listeye çevirirdi). Parola özeti transaction dışında hesaplanır.
3. **Kütüphane çalışırken migration yapmaz.** Şema `auth`, kütüphanenin üretecinin yazdığı SQL'in incelenmiş hâlidir. Bir test, kurulu sürümün beklediği tabloları migration'ın kurduklarıyla sütun sütun karşılaştırır: yükseltme sessizce sapamaz.
4. **Hiçbir HTTP yolu yoktur.** Kütüphanenin istek işleyicisi dışa verilmez; kendi kayıt (sign-up) fonksiyonu da kapalıdır.

## Advisory incelemesi (2026-12-23)

Kaynak ve ulaşılabilirlik:

| Kaynak | Okunabildi mi |
|---|---|
| npm registry advisory verisi (`pnpm audit`, toplu uç) | Evet: 1.7.31 için kayıt yok |
| [OSV](https://osv.dev/list?q=better-auth&ecosystem=npm) (GitHub advisory veritabanının kopyası) | Evet: `better-auth` için 27 kayıt; 1.7.31'i etkileyen yok. Dolaylı paketlerin sürümlerinde de yok |
| Yayıncının güvenlik yazıları: [Haziran](https://better-auth.com/blog/security-update-june-2026), [Kasım 2026](https://better-auth.com/blog/security-release-2026-11-03) | Evet |
| [CHANGELOG](https://github.com/better-auth/better-auth/blob/main/packages/better-auth/CHANGELOG.md) (ham dosya) ve paketin kendi kaynak kodu | Evet |
| GitHub'daki [advisory sekmesi](https://github.com/better-auth/better-auth/security/advisories) ve sürüm sayfaları | **Hayır** (erişim engelli, 403) |

`better-auth` paketinin yayımlanmış 27 kaydının tamamı ve yayıncının Kasım listesinden OSV'de olmayanlar. "Kullanıyor muyuz", bugünkü yapılandırmaya göredir. Önem derecesi OSV'deki, yoksa yayıncınınkidir. OSV kaydının adresi `https://osv.dev/vulnerability/<kimlik>` biçimindedir.

| Advisory | Yayın | Önem | Etkilenen özellik | Düzeltildiği sürüm | Kullanıyor muyuz | Sonuç |
|---|---|---|---|---|---|---|
| GHSA-fvxx-76fc-893x | 2026-11-03 | Orta | iptal edilen oturumun ikincil depoda veya cookie önbelleğinde yaşaması | 1.7.16 | Oturum evet; önbellek ve ikincil depo **hayır** | Etkilenmiyoruz; ikisi de kapalı ve testli |
| GHSA-xg6x-h9c9-2m83 | 2026-04-03 | Kritik | cookie önbelleğiyle iki adımlı girişin atlanması | 1.4.9 | Hayır | Etkilenmiyoruz |
| GHSA-p6v2-xcpg-h6xw | 2026-05-15 | Yüksek | hız sınırının IPv6 adresini tek tek sayması | 1.4.17 | Hayır: sınır bizim | Aynı hata bizde yok: /64 tek istemcidir, testli |
| GHSA-44jh-23m7-hpcf | 2026-10-27 | Düşük | veritabanındaki hız sınırının yarışması | 1.7.7 | Hayır | Etkilenmiyoruz |
| GHSA-x732-6j76-qmhm | 2025-12-16 | Yüksek | çift eğik çizgiyle kapalı yolların açılması | 1.4.5 | Hayır: HTTP yolu yok | Etkilenmiyoruz |
| GHSA-569q-mpph-wgww | 2025-12-01 | Yüksek | dışarıdan `basePath` değişikliğiyle hizmet kesintisi | 1.4.2 | Hayır: HTTP yolu yok | Etkilenmiyoruz |
| GHSA-36rg-gfq2-3h56, GHSA-vp58-j275-797x, GHSA-hjpm-7mrm-26w8, GHSA-9x4v-xfq5-m8x5, GHSA-8jhw-6pjj-8723 | 2024-12-30 – 2025-07-07 | Düşük – Yüksek | yönlendirme ve kaynak denetimi, hata sayfası, e-posta doğrulama yolu | 1.2.10 veya öncesi | Hayır: HTTP yolu yok | Etkilenmiyoruz |
| GHSA-2vg6-77g8-24mp | 2026-07-07 | Düşük | silinen kullanıcının ikincil depodaki oturumları | 1.6.11 | Hayır | Etkilenmiyoruz |
| GHSA-hwq2-v29r-p69r | 2026-11-03 | Orta | e-posta değiştirme bağlantıları | 1.7.16 | Hayır | E-posta değişikliği eklenirse yeniden bakılır |
| GHSA-g38m-r43w-p2q7, GHSA-9hm7-xhfp-cx58, GHSA-wxw3-q3m9-c3jr, GHSA-r4xp-prcw-77qf | 2026-05-15 – 2026-11-03 | Orta – Yüksek | OAuth ile giriş ve hesap bağlama | 1.7.16 veya öncesi | Hayır | SSO (M4) kararında yeniden bakılır |
| GHSA-965c-763c-88jm, GHSA-qq9h-g4jm-xgf3, GHSA-2f9c-7xj7-gh55 | 2026-07-24 – 2026-11-03 | Orta – Kritik | magic link ve e-posta kodu | 1.7.16 veya öncesi | Hayır | Etkilenmiyoruz |
| GHSA-pw9m-5jxm-xr6h, GHSA-9h47-pqcx-hjr4, GHSA-86j7-9j95-vpqj, GHSA-7w99-5wm4-3g79, GHSA-392p-2q2v-4372 | 2026-07-07 | Yüksek – Kritik | OAuth/OIDC **sağlayıcısı** ve MCP eklentileri | 1.6.13 veya öncesi | Hayır | Etkilenmiyoruz |
| GHSA-q84f-53jg-9ppm, GHSA-cq3f-vc6p-68fh | 2026-06-04 – 2026-10-27 | Yüksek | cihaz yetkilendirme eklentisi | 1.7.0 veya öncesi | Hayır | Etkilenmiyoruz |
| GHSA-q747-mqgr-4gh7, GHSA-g95c-wqvr-8c3j | 2026-11-03 – 2026-12-22 | Orta – Yüksek | telefon numarası ve yönetici eklentileri | 1.7.16 | Hayır | Etkilenmiyoruz |
| GHSA-fmh4-wcc4-5jm3, GHSA-c85h-5mrr-mgx4 | 2026-07-07 – 2026-11-03 | Orta – Yüksek | organizasyon eklentisi | 1.7.16 veya öncesi | Hayır; ADR-0014 yasaklar | Etkilenmiyoruz |
| GHSA-99h5-pjcv-gr6v, GHSA-wmjr-v86c-m9jj | 2025-10-09 – 2025-11-26 | Düşük – Yüksek | API anahtarı ve çoklu oturum eklentileri | 1.4.0 veya öncesi | Hayır | Etkilenmiyoruz |
| GHSA-48c2-w96j-mv3m | 2026-11-03 | Orta | MySQL'de sıra numaralı kimlikler (`@better-auth/kysely-adapter`) | 1.7.16 | Hayır | Etkilenmiyoruz |

Yayıncının listelerindeki `sso`, `scim`, `oauth-provider`, `expo`, `electron`, `stripe` ve `passkey` paketleri kurulu değildir.

**Değerlendirme.** Geçmiş kalabalıktır ama toplanma yeri bellidir: OAuth, OIDC sağlayıcısı ve eklentiler. E-posta, parola ve veritabanı oturumundan oluşan kullandığımız yüzeyde, bizim yapılandırmamızla sömürülebilecek bir kayıt bulunmadı. SSO veya herhangi bir eklenti açılırken bu tablo yeniden yazılır.

**Lisans ve sahiplik.** MIT. Yayıncı 2026-07-07'de [Vercel'e katıldı](https://better-auth.com/blog/better-auth-joins-vercel); lisans değişmedi. AI SDK ile aynı tedarikçidir ([BUILD_VS_ADOPT](../../architecture/BUILD_VS_ADOPT.md) §5).

**Sürüm sıklığı.** 251 kararlı sürüm. Son dört ayda (2026-08-18 – 2026-12-18) 1.7 hattında 32 sürüm: ortalama dört günde bir. **Yalnız en son sürüm desteklenir** (yayıncının `SECURITY.md` dosyası): geride kalmak, yamasız kalmaktır.

**Kaldırılan iki kenar.** Paket `vitest` ve `pg`'yi isteğe bağlı peer olarak adlandırır; pnpm bunları bizim kopyalarımıza bağlardı ve test araçları gönderilen kodda sayılırdı. `pnpm-workspace.yaml` ikisini kaldırır; bağımlılık kapısı bu biçimi yalnız kapalı listesindeki iki çift için kabul eder ([CI_GATES](../../process/CI_GATES.md)). **Bu, üretim listesini ve SBOM'u doğru yapar; çalışma anında bir engel değildir:** kütüphane iki paketi de pnpm'in ortak `node_modules/.pnpm/node_modules` klasöründen yine bulabilir. Gerçek engeller ikidir: içe aktarma kuralı kütüphanenin veritabanı açan girişlerini yasaklar ve kütüphaneye hiçbir bağlantı bilgisi verilmez.

**1.7.31.** 2026-12-18'de, kaynak kanıtıyla (provenance) yayımlandı. 18 dolaylı paket getirir (yalnız bu paketle gelenler); hepsi MIT, hiçbirinin kurulum betiği yok.

### Doğrulanamayanlar

- GitHub advisory sekmesi okunamadı. Yayıncının 3 Kasım'da duyurduğu 12 kayıttan `better-auth` ile kendi veritabanı bağdaştırıcılarını ilgilendirenlerin yedisi OSV'de **hâlâ yoktur**; biri ancak 22 Aralık'ta göründü. Yani **`pnpm audit` yedi hafta geriden gelebilir** ve tek başına uyarı kanalı sayılamaz. Sekmenin elle bir kez okunması koordinatöre kalır.
- Yayımlanmamış (ambargolu) açıklar doğal olarak görülemez.

## Yapılandırma kararları

| Konu | Karar |
|---|---|
| Oturum | Veritabanında. Kullanılmadan 12 saat, en çok 7 gün `[Ruling]`; ikisi de ayardır (`AUTH_SESSION_IDLE_MINUTES`, `AUTH_SESSION_ABSOLUTE_MINUTES`). Mutlak sınır kütüphanenindir, boşta kalma sınırını biz ekledik: kütüphanede ikisi birlikte yoktur. Son kullanım en çok 5 dakikada bir yazılır |
| Cookie önbelleği | **Kapalı**: önbellekteki oturum iptalden sonra yaşardı |
| Cookie | `__Host-session`: `HttpOnly`, `Secure`, `SameSite=Lax`, yol `/`, alan adı yok. Tarayıcı bu öneki başka biçimde kabul etmez. İçeriği rastgele belirteç ve imzadır. `Secure` yalnız `AUTH_ALLOW_INSECURE_LOOPBACK=true` **ve** loopback `http` adresiyle kalkar |
| Sır | `AUTH_SECRET_FILE`; yoksa, 32 karakterden kısaysa, 8'den az farklı karakter taşıyorsa (`aaaa…` gibi bir dolgu; rastgele 32 onaltılık basamakta ortalama 14 farklı karakter vardır) veya dosyasını sahibinden başkası yazabiliyorsa `api` başlamaz. Bu bir güç ölçüsü değildir: güç, sırrın rastgele üretilmesinden gelir. Değişmesi bütün oturumları bitirir |
| Ortam değişkenleri | `BETTER_AUTH_` ile başlayan herhangi biri varsa port açılmaz. Kütüphane bunları koddan **üstün** tutar: `BETTER_AUTH_TELEMETRY` kapalı telemetriyi açar, `BETTER_AUTH_SECRETS` verdiğimiz sırrın yerine geçer |
| Parola özeti | `node:crypto`'nun scrypt'i, OWASP'ın scrypt için en düşük ayarıyla: N=2^17, r=8, p=1, 16 bayt rastgele tuz, 32 bayt anahtar (özet başına 128 MiB). Kütüphanenin varsayılanı (N=2^14, r=16) bunun altındaydı ve biçimi parametreleri yazmazdı. **Kendi algoritmamız değildir:** standart bir fonksiyonun ayarı ve kendi sürümlü biçimimizdir (`$scrypt$v=1$ln=17,r=8,p=1$tuz$anahtar`), kütüphanenin bunun için verdiği iki fonksiyonla bağlanır. Doğrulama parametreleri kayıttan okur; bizim biçimimizde olmayan, bizden zayıf ya da aşırı bellek isteyen değer aynı iş yapıldıktan sonra reddedilir. Parametre ileride artırılırsa eski özetler, kişinin bir sonraki **başarılı** girişinde yenilenmelidir (bugün yenileyen kod ve `auth."account"` üzerinde `UPDATE` yetkisi yoktur) |
| Eşzamanlı özet | Süreç genelinde en çok 2 (`AUTH_MAX_PARALLEL_HASHES`), sıra bekleme en çok 3 sn (`AUTH_HASH_WAIT_MS`). Parola özeti için süreç başına yaklaşık **256 MiB** bellek ayrılmalıdır. Dolunca port `AuthBusyError` (`UNAVAILABLE`) ile **reddeder**: `{ ok: false }` değildir ve kimsenin hanesine yazılmaz |
| Telemetri | Açıkça kapalı; test, hiçbir istek çıkmadığını ve açılsa testin bunu göreceğini gösterir |
| Parola | En az 12, en çok 128 karakter: ikinci adım henüz yoktur |
| Hız sınırı | 15 dakikada başarısız giriş: bir istemciden bir adrese 10, bir adrese toplam 100, bir istemciden toplam 50 (istemci: IPv4 adresi veya IPv6'da /64). Altyapı hatası ve "meşgul" sayılmaz. Bellek sınırlıdır (tür başına 100.000 anahtar): yer açmak için yalnız sınırına **ulaşmamış** en eski anahtar silinir, kilitli olan hiç silinmez; hepsi kilitliyse yeni anahtar kabul edilmez. Saklanan her anahtar sahibine bir parola özetine mal olur; 128 karakterden uzun parola sayılmadan ve özetlenmeden reddedilir. Kütüphaneninki yalnız kendi yollarını sınırlar, bu yüzden bizimdir. **Bellektedir: her süreç kendi sayar ve yeniden başlatınca sıfırlanır.** Birden çok süreç açılmadan önce ortak bir sayaca taşınır |
| Günlük | Kütüphanenin günlüğü kapalıdır; giriş hatasının nedenini yazardı. Altyapı hatası yutulmaz, çağırana gider |

**Tek tip ret.** Bilinmeyen adres, yanlış parola, devre dışı kişi, ASCII dışı adres ve hız sınırı aynı `{ ok: false }` sonucunu verir. Adres bilinse de bilinmese de parola özeti bir kez hesaplanır; süre bunun ötesinde eşitlenmez. **Kalan zaman izi:** bilinmeyen adres 1, bilinen adreste yanlış parola 2, doğru parolayla devre dışı kişi 3 kısa transaction yapar. Metin olmayan girdi ve çok uzun parola hiç iş yapmadan reddedilir; bunlar adres hakkında bir şey söylemez. Hız sınırına takılan istek özet hesaplamaz, bu yüzden daha hızlıdır.

**Altyapı hatası.** Başarılı bir giriş yedi transaction yapar. Herhangi birinde kesinti olursa çağıran bir ret değil hata alır, deneme kişinin hanesine yazılmaz ve açılmış oturum silinir (veritabanı hiç cevap vermiyorsa satır kalır; cookie'si kimseye verilmemiştir).

**Oturumu kim açabilir.** Kütüphane oturum açmadan önce kişinin var ve etkin olduğunu sorar (`session.create.before`). Hiç kimseye ait olmayan kimlik bilgisi ve devre dışı kişi bir an için bile oturum alamaz. Her doğrulamada kişi yeniden sorulur.

## Şema `auth`

Sahibi `app_owner`. `app_runtime` ve `PUBLIC` hiçbir yetki taşımaz, `USAGE` dahil.

| Tablo | `app_auth` |
|---|---|
| `auth."user"` | `SELECT`, `INSERT`, `DELETE` (yarım kalan kimlik bilgisini geri almak için; hesap ve oturumlar onunla silinir) |
| `auth."account"` | `SELECT`, `INSERT` |
| `auth."session"` | `SELECT`, `INSERT`, `DELETE`; `UPDATE` yalnız `updatedAt` |
| `auth."verification"` | yok: kullanan bir özellik açık değildir |

Üretecin şemasına tek ek: `auth."account"` üzerinde `UNIQUE ("providerId", "accountId")`; ikinci bir satır başka bir parola taşıyabilirdi. Şema testi, kütüphaneye verdiğimiz seçeneklerin aynısıyla sütunları, anahtarları, tekil kısıtları, başvuruları ve index'leri karşılaştırır; bilerek eklenenler testte adıyla yazılıdır.

**RLS açık ve zorlanmıştır** (`app_auth` için `true` policy; `verification` için policy yok). Daha sıkı olan seçenek budur ve bağdaştırıcı onunla çalışır. İki kazancı vardır: yanlışlıkla yetki verilen başka bir rol satır göremez; PostgreSQL, RLS olan tabloda reddettiği satırın değerlerini (belirteç, parola özeti) hata metnine yazmaz.

**Katalog kapısı** tabloların kapalı listesini, her birinin tam yetkisini ve policy'sini sabitler. **Açılışta** tenant havuzunun rolü `auth` şemasında ya da içindeki bir nesnede herhangi bir yetki taşıyorsa uygulama başlamaz (`auth-schema-privilege`).

**Açılışın hâlâ denetlemedikleri:** `app_auth`'un bu şemadaki fazla veya eksik yetkisi; tablolardaki RLS'in kapatılması veya policy'nin değişmesi; `app_owner`, `app_runtime` ve `app_auth` dışında bir role verilen yetki; şemadaki fazladan tablo, trigger veya view. Bunları yalnız katalog kapısı, sıfırdan kurulan veritabanında görür. Tam karşılaştırma ayrı bir görevdir (ADR-0025, sınır 4).

## Kişi oluşturma ve kapatma

`provisionUser`: (1) girdi ve adres denetlenir; (2) kimlik bilgisi oluşturulur, hiç kimsenin değildir ve oturum açamaz; (3) kişi, kimliğiyle birlikte **tek `INSERT`** ile yazılır.

| Nerede durursa | Ne kalır |
|---|---|
| 2'nin ortasında | parolasız veya kimseye ait olmayan kayıt; giriş yok |
| 2 ile 3 arasında (süreç öldü) | kimseye ait olmayan kimlik bilgisi; giriş yok. 30 dakikadan eskiyse aynı adres için yenisi yapılırken **silinir**, eski parolayla devralınmaz; daha yeniyse `CONFLICT` |
| 3 reddedildi | kimlik bilgisi geri alınır |
| 3'ün `COMMIT` cevabı kayboldu | kimlik aranır: kişi varsa iş tamamdır, yoksa geri alınır |
| 3'ün `COMMIT`'i, aramadan **sonra** tamamlandı | kimliği yazılı ama kimlik bilgisi silinmiş kişi; giriş yok. `provisionUser` ve `finishUser` ikisi de `CONFLICT` verir: **onaran bir yol yoktur**, elle düzeltilir. Kapalı yönde bir hatadır ve ancak kopan bağlantının arkasındaki sunucu geç commit ederse olur |

- Kimliği olmayan kişi yalnız `finishUser` ile tamamlanır; giriş denemesi hiçbir zaman kişi oluşturmaz veya tamamlamaz. Adresin o kişiye ait olduğuna çağıran kefildir: e-posta doğrulaması henüz yoktur.
- Kimlik bilgisi yalnız kendi adresindeki kişiye bağlanır: `linkIdentity` ve `createUser` adresleri karşılaştırır; `linkIdentity` paketten dışa verilmez.
- `disabled` yapmak oturumları bitirir. Bitirilemezse hata döner ve oturumlar yine reddedilir; kişi yeniden açılmadan **önce** oturumlar bitirilir, yoksa eski oturum dirilirdi.

## Service identity bu porttan geçmez

Port yalnız insanın e-posta ve parolasını alır; `VerifiedSession` bir aktör türü taşımaz. `agent` türündeki aktör, kendi kayıtlarımızdan ve doğrulanmış iş zarfından `issueTenantContext` ile verilir (A2-06). Kütüphanenin API anahtarı, OAuth sağlayıcısı ve ajan eklentileri kurulu veya açık değildir; bu yolla bir ajan kimliği üretilemez. Bu görevde service identity tablosu yoktur.

## Acil yama

1. **Fark eden:** gecelik `pnpm audit` geç kalabildiği için birincil kanal yayıncının [güvenlik yazıları ve RSS'i](https://better-auth.com/blog/rss.xml) ile GitHub advisory sekmesidir. İzlemeyi koordinatör kurar; **otomatik bir izleyici henüz yoktur (açık iş).**
2. **Değerlendirme:** advisory yukarıdaki tabloya bir satır olarak yazılır. Kullandığımız özellikteyse acildir.
3. **Yükseltme:** kendi `chore(deps)` commit'i; şema karşılaştırma testi ve port sözleşme testleri yeşil olmalıdır.
4. **Üç günlük bekleme:** bugün **aşılamaz**. Süre hem `pnpm-workspace.yaml`'da hem kapıda zorunludur ve istisna anahtarı (`minimumReleaseAgeExclude`) yasaktır. Üç günden yeni bir düzeltme gerekiyorsa kapıya tek paket, tam sürüm, gerekçe ve bitiş tarihiyle bir istisna türü eklenir: bu bir kapı değişikliğidir, kritik incelemeden ve owner onayından geçer ve bu ADR'ye kaydedilir. İstisna türünü önceden kurmak önerilir. **Not (2026-12-29):** owner, bu istisnanın her seferinde kendisine sorulmasına karar verdi; onay görev kaydına da yazılır.
5. **O arada:** oturumlar `AUTH_SECRET` değiştirilerek topluca bitirilebilir.

## Vazgeçme koşulu

Şunlardan biri olursa Keycloak bağdaştırıcısına geçilir (karar owner'ın): kullandığımız özellikte düzeltilmemiş yüksek veya kritik advisory; izin verici lisansın kaybı; kütüphanenin kendi havuzunu, çok deyimli transaction'ı ya da çalışırken migration'ı zorunlu kılması. `packages/identity/test/support/auth-port-contract.ts` ikinci bağdaştırıcıyı aynı dosyayla sınar. Kişiler `(issuer, subject)` ile bağlıdır; bu bağdaştırıcının `issuer` değeri `local`'dır, geçiş bu değerin değişmesidir.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Kütüphaneye `app_auth` havuzu vermek | Kapının denetimlerini, süre sınırlarını ve deyim filtresini atlayan ikinci yol |
| Kütüphanenin kendi hız sınırı | Yalnız kendi HTTP yollarında çalışır |
| `auth` tablolarında RLS'i kapatmak | Tek engel yetki listesi kalırdı; hata metinleri satır değerlerini gösterirdi |
| Oturum belirtecini özetleyerek saklamak | **Şimdilik alınmadı, yapılabilir:** bağdaştırıcımız yazarken ve ararken özetleyebilir. Belirteç cookie'ye ancak `AUTH_SECRET` ile dönüşür; kazancı yalnız hem veritabanını okuyan hem sırrı bilen birine karşıdır, bedeli kütüphanenin döndürmesini beklediği değeri bağdaştırıcıda değiştirmektir |

## Sonuçlar

- Kolaylaşan: giriş ek servis olmadan çalışır; hangi rolün neyi gördüğü katalogdan okunur.
- Zorlaşan: kütüphane sık sürüm yayımlar ve yalnız sonuncusu desteklenir; her yükseltme bağdaştırıcıyı ve şemayı yeniden sınar.
- **Doğrulamanın bedeli:** her istekte üç kısa transaction (oturum, kütüphanenin kullanıcısı, kişi).

### Kabul edilen sınırlar ve boşluklar

1. **Davet, parola sıfırlama ve e-posta doğrulama yoktur:** M1'de e-posta gönderen görev yoktur. Parolasını unutan kişiye yeni parola verilemez. MFA, SSO, SCIM ve SAML da yoktur.
2. **Adresi bilen biri girişi yine engelleyebilir.** Bir istemci bir adrese 10 yanlış deneme yapabilir; adresi herkese kapatmak 100 yanlış deneme, yani **on istemciden onar deneme** ister ve her 15 dakikada yinelenmelidir. On istemci on ayrı kişi demek değildir: tek bir IPv6 müşterisinin on ayrı /64 ağı da olabilir. Var olan oturumlar çalışmayı sürdürür. Aynı ofisten (tek dış adres) gelen biri, ofisteki kişiyi o ofisten girişte kilitleyebilir. Ayrıca sınırına **ulaşmamış** bir sayaç, hepsi "meşgul" ile biten 100.000 eşzamanlı denemeyle silinebilir; sınırına ulaşmış olan silinemez. Alternatifi, sınırsız parola denemesidir.
3. **Süresi dolan oturum satırı, cookie'si bir daha gelmezse kalır.** Temizleyen iş yoktur; iş altyapısından (A1-06) sonra eklenir.
4. **Yalnız giriş öncesi rolü ele geçiren biri herhangi bir kişi olarak giriş yapabilir; `AUTH_SECRET` gerekmez.** Bütün parola özetlerini ve belirteçleri okur. Bir kişinin `auth."user"` satırını silip aynı kimlik ve adresle yeniden ekler, kendi seçtiği parolanın özetini taşıyan bir hesap yazar ve o parolayla girer; incelemede bu yapıldı. Neden: giriş ile kimlik bilgisi oluşturma aynı roldedir. Aynı rolle iki yol daha denendi ve çalıştı: kendi hesabını kendi kişisinden ayırıp kurbanın `app.app_user` satırındaki `auth_subject`'e yazmak ve **kendi** parolasıyla girmek; kendi oturum satırını silip aynı belirteçle kurbanın adına yeniden eklemek ve **kendi** cookie'siyle devam etmek (cookie yalnız belirteci imzalar, oturumun kimin olduğunu değil). **Planlanan ayrı görev:** rolü ikiye bölmek. Kapatması için şunların **hepsi** gerekir: (a) `auth."user"` ve `auth."account"` üzerinde yazma ve silme, `app.app_user` üzerinde `INSERT` ve `auth_issuer`, `auth_subject` sütunlarında `UPDATE` ayrı bir oluşturma rolüne geçer; (b) `status`'u kimin değiştireceğine karar verilir (giriş rolünde kalırsa devre dışı bir kişiyi yeniden açabilir); (c) oturum satırı sahibine `AUTH_SECRET` ile bağlanır (ör. belirteç ve kişi üzerinden bir imza, her doğrulamada denetlenir). (c)'yi **yetkiler tek başına sağlayamaz:** giriş rolü oturum eklemek zorundadır. **Gerçek müşteri verisinden önce bitmelidir.** **Hem bölme hem (c) yapılana kadar, giriş öncesi rolü eline geçiren herkes herhangi bir kişi olabilir;** bu rolün parolası en sıkı korumayı ister.
5. Kütüphanenin tip dosyaları tarayıcı ve Bun adları kullanır. Üç takma ad ve bir modül bildirimi bağdaştırıcının yanındaki iki `library-*.d.ts` dosyasındadır; **`skipLibCheck` kullanılmaz**, bütün tip dosyaları denetlenir. Bağdaştırıcıyı açacak olan `apps/server`, `tsconfig.json` içindeki `include` listesine bu iki dosyayı ekler (A1-04b).
6. **Başarılı girişler sayılmaz.** Geçerli tek bir hesabı olan istemci iki özet yerini de sürekli meşgul tutup herkesin girişini "meşgul"e düşürebilir; oturum satırları da sınırsız birikir. **Bu yüzden giriş route'u, sonraki görev (A1-04b) şunları eklemeden erişilebilir olmamalıdır:** başarılı girişler için bir bütçe, istemci başına aynı anda çalışan veya bekleyen en çok 2 deneme, kişi başına en çok oturum sayısı.
7. **Yaygın parola listesi denetlenmez:** `aaaaaaaaaaaa` kabul edilir (sonraki görev).

## Uygulama notları

- A1-04b: `app_auth`'un parolasını `loadConfig` ile okur (bugün onu okuyan bir süreç yoktur; bu görev yalnız `AUTH_*` ayarlarını okur ve denetler), portu `createAuthDb` ile açar, `AuthBusyError`'ı 503 olarak çevirir, cookie metinlerini olduğu gibi yazar, `/api/auth/*` yollarının 404 döndürdüğünü sınar. `sessionRef` oturumun kalıcı adıdır; `expiresAt` mutlak sondur.
- Ağ geçidi veya CDN oturum cevaplarını önbelleğe almaz (A1-04b: `Cache-Control: no-store`).
- **A1-04b (uygulandı):** yukarıdaki 6. sınır kapandı: başarılı girişler sayılır, istemci başına en çok iki deneme aynı anda sürer, kişi başına en çok 10 oturum yaşar. Başarılı bir giriş artık yedi değil on transaction yapar; her birinin kaybolan COMMIT yanıtı sınanmıştır.
- **Çerez öneki hakkında düzeltme:** "Tarayıcı bu öneki başka biçimde kabul etmez" cümlesi, adı tam olarak `__Host-` ile **başlayan** çerezler için doğrudur. Kardeş bir alt alan adı, önüne `0xA0` gibi bir bayt konmuş bir adı yerleştirebilir ve kütüphanenin ayrıştırıcısı bu baytı kırpar. Bu yüzden çerez başlığını bağdaştırıcı kendisi okur: ad birebir aynı ve tek değilse oturum yoktur.
