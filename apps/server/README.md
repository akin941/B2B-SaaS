# @aibos/server

`node apps/server/src/main.ts api|worker|migrate`. Fastify ve dinleyen her Node modülü yalnız `src/http/server.ts` içinde kullanılır (lint); `buildServer` yalnız `listen`, `close` ve `inject` verir.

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

## Giriş ayarları

`api`, `AUTH_SECRET_FILE` ve `AUTH_ORIGIN` olmadan veya geçersiz bir değerle başlamaz (değişkenler: [`packages/identity`](../../packages/identity/README.md)). Onları kullanan port A1-04b ile açılır.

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
