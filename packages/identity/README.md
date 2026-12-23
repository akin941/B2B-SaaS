# @aibos/identity

Kişiler (`app.app_user`) ve üyelikler (`app.membership`). Karar ve kabul edilen sınırlar: [ADR-0025](../../docs/decisions/adr/0025-pre-login-database-role.md).

| Fonksiyon | Neyle çalışır |
|---|---|
| `findUserByIdentity`, `findUserByEmail`, `createUser` | `AuthTx`; kimsenin adlandırılması gerekmez |
| `resolveUser` | `AuthDb` ve doğrulanmış oturum; yalnız etkin kişinin kimliğini verir, hiçbir şey oluşturmaz |
| `provisionUser`, `finishUser`, `setUserStatus` | `Accounts` (`AuthDb` ve `AuthPort`): kişi ile giriş yolunu birlikte değiştirir |
| `listMembershipsForUser` | `AuthDb`; yalnız etkin kişi, etkin tenant, etkin ve `internal` üyelik |
| `createMembership`, `setMembershipStatus` | `TenantTx`; üyelik silinmez, `inactive` olur |

- **Kişi `provisionUser` ile oluşturulur.** `createUser` tek başına, giriş yolu olmayan bir kişi yazar; onu yalnız `finishUser` tamamlar. Durum yalnız `setUserStatus` ile değişir, çünkü oturumları da o bitirir.
- **E-posta yalnız ASCII'dir.** ASCII dışı karakter, küçük harfe çevrilmeden **önce** reddedilir (`VALIDATION_FAILED`): Kelvin işareti (U+212A) küçük harfte sıradan `k` olur ve başkasını buldurur. Uluslararası alan adı ASCII biçimiyle (`xn--…`) yazılır. Veritabanı aynı kuralı `CHECK` ile uygular.
- **Posta her zaman kayıtlı adrese gönderilir**, kullanıcının yazdığına değil.
- `toLocaleLowerCase` ve `toLocaleUpperCase` bu pakette yasaktır (ESLint): Türkçe locale `I`'yı `ı` yapar.
- `createMembership` bir kişi kimliğinin var olup olmadığını söyler; davet akışı gelene kadar kabul edilmiştir.

## Giriş (`AuthPort`)

Karar, advisory tablosu, sınırlar: [ADR-0026](../../docs/decisions/adr/0026-auth-trial-result.md).

```ts
import { createBetterAuthPort } from '@aibos/identity/better-auth'; // yalnız apps/server

const auth = await createBetterAuthPort(authDb, authSettings(config)); // süreç başına bir kez
const result = await auth.signIn({ email, password, clientIp }); // ret nedenini söylemez
const session = await auth.verifySession(cookieHeader); // her istekte; önbellek yok
const userId = session && (await resolveUser(authDb, session));
```

- **Reddedilen promise "giriş yok" demek değildir:** veritabanı cevap vermedi demektir. `null` ve `{ ok: false }` yalnız gerçek rettir. `AuthBusyError` (`UNAVAILABLE`): aynı anda çok fazla parola denetleniyor, sonra yeniden denenebilir.
- `setCookies` ve `clearCookies` olduğu gibi gönderilir; port hiçbir cookie'yi kendisi yazmaz.
- `clientIp` güvenilen proxy'den çözülmüş adrestir. Adres olmayan değerler tek bir sayacı paylaşır.
- Açık bir transaction içinde çağrılmaz (`NestedTenantTxError`).
- **Better Auth'u yalnız `src/better-auth/` içe aktarır** (`pnpm boundaries`); testler de aktaramaz.

| Ayar (`AuthEnv`) | Anlamı | Varsayılan |
|---|---|---|
| `AUTH_SECRET_FILE` | cookie'leri imzalayan sırrın dosyası; en az 32 karakter, en az 8 farklı karakter, sahibinden başkası yazamaz | zorunlu |
| `AUTH_ORIGIN` | tarayıcının gördüğü adres, yolsuz: `https://…` | zorunlu |
| `AUTH_ALLOW_INSECURE_LOOPBACK` | `true`: yalnız geliştirmede, loopback `http` adresi | `false` |
| `AUTH_SESSION_IDLE_MINUTES` | kullanılmayan oturumun ömrü | 720 |
| `AUTH_SESSION_ABSOLUTE_MINUTES` | oturumun en uzun ömrü | 10080 |
| `AUTH_MAX_PARALLEL_HASHES` | süreçte aynı anda hesaplanan parola özeti; her biri 128 MiB | 2 |
| `AUTH_HASH_WAIT_MS` | özet sırası için en uzun bekleme | 3000 |

`BETTER_AUTH_` ile başlayan bir ortam değişkeni varsa port açılmaz: kütüphane onu koddaki ayardan üstün tutar.

**Kütüphaneyi yükseltmek:** `test/auth-schema.db.test.ts` kırmızıysa kütüphanenin beklediği şema değişmiştir. Yeni bir migration yazılır (eskisi değiştirilmez), sızıntı kapısının listesi ve `src/better-auth/database.ts` birlikte güncellenir. Sonra advisory tablosu yenilenir.
