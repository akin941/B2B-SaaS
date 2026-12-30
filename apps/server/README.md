# @aibos/server

`node apps/server/src/main.ts api|worker|migrate|sync-catalogue|set-entitlement` (sonuncusu operatörün: [hak yazımı](../../packages/platform/README.md#hakkı-yalnız-operatör-yazar)). Fastify ve dinleyen her Node modülü yalnız `src/http/server.ts` içinde kullanılır (lint); `buildServer` yalnız `listen`, `close` ve `inject` verir.

## Yerelde çalıştırma

`pnpm db:up`, `pnpm db:migrate`, `pnpm db:sync-catalogue` ([izin kataloğu](../../docs/security/PERMISSION_CATALOGUE.md); yapılmadan API başlamaz), `pnpm db:seed` (parolalar `infra/compose/.secrets/fixture-users.json` dosyasında), sonra:

```sh
S=infra/compose/.secrets
DB_HOST=127.0.0.1 DB_PORT=56432 DB_NAME=aibos DB_USER=app_runtime DB_PASSWORD_FILE=$S/app_runtime_password \
DB_AUTH_PASSWORD_FILE=$S/app_auth_password AUTH_SECRET_FILE=$S/auth_secret \
AUTH_ORIGIN=http://localhost:3000 AUTH_ALLOW_INSECURE_LOOPBACK=true node apps/server/src/main.ts api
```

`AUTH_ORIGIN`, tarayıcının gördüğü adrestir: arayüz başka bir portta çalışıp istekleri buraya iletiyorsa o port yazılır.

## Süre sınırları

| Ayar | Neyi sınırlar | Varsayılan | Aralık | Aşılınca |
|---|---|---|---|---|
| `HTTP_HEADERS_TIMEOUT_MS` | başlıkların alınması | 10000 | 100–60000 | 408, bağlantı kapanır |
| `HTTP_REQUEST_TIMEOUT_MS` | isteğin (başlık ve gövde) alınması | 15000 | 100–120000 | 408, bağlantı kapanır; handler çağrılmaz |
| `HTTP_PORT_TIMEOUT_MS` | session, tenant ve policy portları birlikte | 5000 | 100–30000 | 503, `Retry-After`; handler çağrılmaz |
| `DB_TRANSACTION_TIMEOUT_MS` | tek transaction (`createDb`'ye de verilir) | 60000 | 1000–600000 | gate geri alır |
| `HTTP_HANDLER_MARGIN_MS` | handler süresi = transaction sınırı + bu pay; handler çağrılınca başlar | 15000 | 10001–120000 (gate'in bağlantı bekleme süresinden büyük) | 503, `Retry-After` **yok** (sonuç bilinmez) |

**Sınır:** handler payı yalnız bağlantı bekleme süresini kesin olarak karşılar. Rol denetimi, `BEGIN`, açıcı ve `COMMIT` bunun üstüne eklenir; veritabanı yeterince yavaşsa 503'ten sonra commit olabilir. Bu cevap `Retry-After` taşımaz: sonuç bilinmez.

`HTTP_HOST` bir IP adresidir (varsayılan `127.0.0.1`); ad (`localhost` dahil) açılışta reddedilir.

## Bir isteğin sırası

eşleşme → `Cache-Control: no-store` → **origin** → oturum → **oturumun sınırları** → tenant → politika → girdi → handler → cevap denetimi → **cookie** → gönderim. Eşleşmeyen yol, origin'i ne olursa olsun 404'tür.

- **Origin (CSRF):** `GET` ve `HEAD` dışındaki her istekte `Origin` başlığı `AUTH_ORIGIN`'e **birebir** eşit olmalıdır; yoksa, `null` ise veya başkaysa oturum okunmadan 403. Giriş dahildir. `SameSite=Lax` cookie ile birlikte ayrı bir belirteç gerekmez. Tarayıcı dışı bir istemci (ör. `curl`) bu başlığı kendisi yazar. Günlük: `origin-refused`.
- **CORS kapalıdır:** hiçbir cevap `Access-Control-Allow-*` taşımaz.
- **`no-store`:** `session` ve `tenant` route'larının ve cookie yazan route'ların her cevabında, ret ve hata dahil; route'lar bunu yazmaz.
- **Cookie:** yalnız route sözleşmesinden (`cookies`, [`packages/registry`](../../packages/registry/README.md)).

## Giriş ayarları

`api`, `AUTH_SECRET_FILE`, `AUTH_ORIGIN` ve giriş öncesi rolün parolası (`DB_AUTH_PASSWORD_FILE`; rol: `DB_AUTH_USER`, varsayılan `app_auth`) olmadan veya geçersiz bir değerle başlamaz (`AUTH_*`: [`packages/identity`](../../packages/identity/README.md)). `/health/ready` iki havuz da cevap verince hazırdır. `/api/auth/*` yolları yoktur (404).

## Oturum başına sınırlar

| Ayar | Neyi sayar | Varsayılan | Neden | Aşılınca |
|---|---|---|---|---|
| `HTTP_SESSION_REQUESTS_PER_MINUTE` | bir oturumun istekleri | 600 (10–100000) | yoğun çalışan bir kişi dakikada 200'ü geçmez (birkaç saniyede bir ekran, ekran başına en çok on istek) | 429, `Retry-After` |
| `HTTP_SESSION_DENIALS_PER_MINUTE` | politikanın reddettiği istekler | 30 (1–10000) | ekranlar izin verilmeyeni göstermez; her ret bir transaction ve bir insert'tir | 429, `Retry-After`; oturumun **bütün** tenant istekleri pencere bitene kadar tenant adımından önce reddedilir |

- Ret başına veritabanı yazması yoktur: oturum başına dakikada **en çok bir** `auth.requests_limited` olayı yazılır; gerisi yalnız günlük satırıdır.
- **Çıkış sayılmaz** (`endsSession`, gerekçesiyle; başka hiçbir route bunu bildiremez): çalınmış bir cookie'yi paylaşan biri sınırı doldurup sahibinin oturumu kapatmasını engelleyemesin.
- Sayaçlar **süreç başınadır** ve yeniden başlatınca sıfırlanır: N süreçte sınır N katına kadar çıkar. Bellek sınırlıdır (tür başına 100.000 anahtar).
- Kişi başına değil **oturum** başınadır: bir kişinin en çok 10 oturumu vardır.
- **Kapsamadığı:** oturumu olmayan istekler (geçersiz imza veritabanına ulaşmaz; imzası geçerli ama bitmiş bir cookie istek başına bir sorgudur) ve sınırın kendisinden önceki oturum denetimi (üç–dört kısa transaction). Dışa açılırken ağ düzeyinde sınır vekilin işidir.

## Worker

`worker`, olay tüketicilerini çalıştırır ([packages/events](../../packages/events/README.md)); tüketici listesi `src/worker.ts` içindedir ve şimdilik boştur. HTTP dinlemez, `AUTH_*` değişkenlerini okumaz. PostgreSQL'e **doğrudan** bağlanır, pooler'a değil.

| Değişken | Anlamı |
|---|---|
| `DB_HOST`, `DB_PORT`, `DB_NAME` | `api` ile aynı |
| `DB_USER`, `DB_PASSWORD_FILE` | handler'ların rolü (`app_runtime`) |
| `DB_TRANSACTION_TIMEOUT_MS` | `api` ile aynı; işin kira süresine sığmayan değerle, tüketicisi olan worker başlamaz |
| `DB_QUEUE_USER` (varsayılan `app_queue`), `DB_QUEUE_PASSWORD_FILE` | iş kütüphanesinin rolü |

İki rolden biri denetimden geçmezse, sır eksikse veya kuyruk tabloları yoksa süreç 1 ile çıkar. `SIGTERM` veya `SIGINT`: yeni iş alınmaz, süren handler'lar biter, sonra iki havuz kapanır. Süren handler en çok bir denemenin en uzun süresi kadar (varsayılanlarla 110 sn) beklenir. O sürede bitmeyen işi kütüphane başarısız sayar: bir deneme harcanır, iş yeniden denenir (yaptığı iş commit edilmişse `processed_event` ikincisini önler) ve süreç yine 0 ile çıkar. Kapanışın tamamı 10 sn daha uzun sürerse (**120 sn**) süreç 1 ile çıkar. Container'ın durdurma süresi bunun üzerinde olmalıdır.

## Kapanış

`SIGTERM` veya `SIGINT`: yeni istek alınmaz; boşta olan veya hâlâ istek gönderen bağlantılar `HTTP_REQUEST_TIMEOUT_MS` sonunda kapatılır; alınmış istekler handler süresi içinde biter; sonra havuz kapanır. İkinci sinyal (hangisi olursa olsun) süreci hemen sonlandırır.

**Toplam kapanış sınırı:** `HTTP_REQUEST_TIMEOUT_MS + HTTP_PORT_TIMEOUT_MS + DB_TRANSACTION_TIMEOUT_MS + HTTP_HANDLER_MARGIN_MS + 5000` (varsayılanlarla **100 sn**). Aşılırsa süreç 1 ile çıkar. **Container'ın durdurma süresi (stop grace period) bunun üzerinde olmalıdır.**

## Proxy

`HTTP_TRUSTED_PROXIES` virgülle ayrılmış adres listesidir; boşsa hiçbir yönlendirme başlığına güvenilmez. **Proxy'lerin tam adreslerini yazın.** IPv4'te /8'den, IPv6'da /16'dan geniş ağ, bütün IPv4'ü kapsayan IPv6 ağı ve IPv4-mapped aralıkta /104'ten geniş ağ açılışta reddedilir.

## Günlük

Her satır `src/logging.ts` içindeki **tek fonksiyondan** geçer; standard error'a bir JSON satırı yazılır. Pino ve Fastify logger'ı yoktur; `console.*` lint hatasıdır (komut satırı girişleri adlarıyla muaftır).

- **Kapalı alan kümesi:** `time`, `level`, `event`, `requestId`, `route`, `method`, `status`, `durationMs`, `tenantId`, `actorType`, `actorId`, `code`, `sqlstate`, `jobId`, `queue` (kuyruğun, yani tüketicinin adı), `reason` (işin yapılmama gerekçesi, kod), `eventId`, `error` (ad), `at` (yalnız dosya ve satır), `port`, `check`, `fields` (şema yolları), `count`; fonksiyonun kendisi `dropped` ve `truncated` ekler. Bilinmeyen alan ve biçimine uymayan değer düşürülür ve `dropped` ile sayılır.
- Gizli biçimli değer (`scripts/ci/secret-rules.toml`'un biçimden tanınan kuralları; test ikisini eşit tutar) ve her `Secret` `[redacted]` olur.
- Hata iletisi, PostgreSQL `detail`, `where`, `hint`, parametreler, gövde, başlık, cookie, sorgu dizesi ve ham URL hiçbir zaman yazılmaz; `route` route kimliğidir.
- Satır en çok **4096 bayttır**; aşan kayıt `time`, `level`, `event`, `requestId`, `route`, `tenantId`, `code` (sığanlar) ve `truncated: true` olarak yazılır.
- Her cevaplanan istek için bir `request` satırı vardır. **İstisna:** yalnız "bekleyin" diyen cevaplar (meşgul 503, sınır aşımı 429) istemci başına dakikada **bir** `warn` satırı yazar, yığın izi olmadan; kalanların sayısı, pencere bitince yazılan ilk satırla veya kapanışta `told-to-wait` satırında (`count`, ilk satırın `requestId`'si) gelir. Route'lara hiç ulaşmayan socket düzeyi ret (bozuk HTTP 400, başlık taşması 431, süre aşımı 408) de bir `request` satırı yazar: `status`, `code` ve yalnız 408'de `requestId` (route ve method yoktur). Kimsenin yakalamadığı hata ve ret `uncaught` olarak yazılır ve süreç 1 ile sonlanır (`endOnUncaught`, yalnız `main.ts`).
- `console` lint hatası çağrıda, takma adda, parçalamada ve `globalThis.console`'da görülür. Görülmeyenler: `globalThis`'ten parçalayarak veya hesaplanmış adla alınan `console`, `process.stdout`/`stderr`, `node:util`. Test dosyaları (`test/**`, `*.test.ts`) glob ile muaftır.
- `errorFields` hiç hata fırlatmaz; okunamayan alan yazılmaz. Mesajı birden çok satır olup `stack`'teki yerinden farklılaştırılmış uydurma bir hatada, mesaj içindeki `at …` biçimli bir satır çerçeve sanılabilir.
- **Sınırlar:** Node'un kendi uyarıları (`process.emitWarning`) ve `main.ts`'nin kısa durum satırları (`server: …`) bu fonksiyondan geçmez. Biçim denetimi yalnız biçimi tanınan sırları yakalar: izin verilen bir alana yazılan tek kelimelik kişisel veri (ör. bir hata adı yapılmış ad) tanınamaz.

## Ret kaydı

Tenant bağlamı olan bir isteğin guard tarafından reddi (`policy` hayır dedi veya hata verdi) o tenant'ın audit'ine `outcome = denied`, route kimliği ve izin ile yazılır (`recordDenied`). Cevap (durum, gövde, başlıklar) değişmez. Kayıt cevaptan önce, port süresinden **kalan** kadar beklenir; süre yetmezse 403 yine verilir ve yazma arkada sürer. Yazılamazsa `audit-failed` günlüğe düşer. **Yük çarpanı:** reddedilen her istek bir kısa transaction (bir insert) demektir (ölçülen: aynı anda 1.000 ret, havuz 10: başka bir transaction 1,7–2,5 sn bekledi). Bu yüzden bir oturumun yazılan ret sayısı dakikada 30 ile sınırlıdır ([yukarıda](#oturum-başına-sınırlar)); aynı anda gelenler de bu sayıyı aşamaz.

**Geç hata:** süresi dolmuş (503 almış) bir handler sonradan hata verirse, özellikle `TenantTxOutcomeUnknownError` ile, isteğin kimliğini taşıyan tek bir `handler-failed-late` satırı yazılır. Sonradan **başarırsa** ve `GET` değilse `handler-finished-late` yazılır; handler bir oturum açmışsa o oturum bitirilir (`take-back-failed`: bitirilemedi, cookie'si kimsede yok).

Kapanış sırasında henüz yazılmamış bir ret kaydı (port süresini aşıp arkada süren) kaybolabilir.
