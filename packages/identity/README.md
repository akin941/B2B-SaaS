# @aibos/identity

Kişiler (`app.app_user`) ve üyelikler (`app.membership`). Karar ve kabul edilen sınırlar: [ADR-0025](../../docs/decisions/adr/0025-pre-login-database-role.md).

| Fonksiyon | Neyle çalışır |
|---|---|
| `findUserByIdentity`, `findUserByEmail`, `createUser` | `AuthTx`; kimsenin adlandırılması gerekmez |
| `resolveUser` | `AuthDb` ve doğrulanmış oturum; yalnız etkin kişinin kimliğini verir, hiçbir şey oluşturmaz |
| `provisionUser`, `finishUser`, `setUserStatus` | `Accounts` (`AuthDb` ve `AuthPort`): kişi ile giriş yolunu birlikte değiştirir |
| `listMembershipsForUser` | `AuthDb`; yalnız etkin kişi, etkin tenant, etkin ve `internal` üyelik |
| `createMembership`, `setMembershipStatus` | `TenantTx` ve onu açan context; üyelik silinmez, `inactive` olur |
| `createSessions` | `AuthPort`, `AuthDb`: oturum route'larının yaptığı her şey (giriş, çıkış, görünüm, tenant seçimi) |
| `createSessionResolver`, `createTenantContextResolver` | sunucunun iki portu; her istekte veritabanına sorar, önbellek yok |

Kişi ve üyelik yazmaları audit olayını **aynı transaction'da** yazar (`membership.create`, `membership.set_status`; `user.created`, `user.disabled`, `user.enabled`): olay yazılamazsa değişiklik de yoktur. `requestId` verilmezse işlem kendi kimliğini üretir. `finishUser`'ın henüz olayı yoktur.

- **Kişi `provisionUser` ile oluşturulur.** `createUser` tek başına, giriş yolu olmayan bir kişi yazar; onu yalnız `finishUser` tamamlar. Durum yalnız `setUserStatus` ile değişir, çünkü oturumları da o bitirir.
- **E-posta yalnız ASCII'dir.** ASCII dışı karakter, küçük harfe çevrilmeden **önce** reddedilir (`VALIDATION_FAILED`): Kelvin işareti (U+212A) küçük harfte sıradan `k` olur ve başkasını buldurur. Uluslararası alan adı ASCII biçimiyle (`xn--…`) yazılır. Veritabanı aynı kuralı `CHECK` ile uygular.
- **Posta her zaman kayıtlı adrese gönderilir**, kullanıcının yazdığına değil.
- `toLocaleLowerCase` ve `toLocaleUpperCase` bu pakette yasaktır (ESLint): Türkçe locale `I`'yı `ı` yapar.
- `createMembership` bir kişi kimliğinin var olup olmadığını söyler; davet akışı gelene kadar kabul edilmiştir.

## Oturum ve aktif tenant

- **`app.active_tenant`:** oturum başına bir satır. Anahtarı **kütüphanenin satır kimliğidir** (`sessionRef`): cookie'nin değeri veya belirteç değildir, onunla giriş yapılamaz. Satır bir seçimdir, izin değildir.
- **Her istekte** seçim, üyelik, tenant ve kişi **tek deyimde** okunur; biri kapanınca sonraki istek reddedilir. "Böyle bir tenant yok", "üye değil", "askıda", "seçilmemiş" aynı cevaptır.
- Tek etkin üyeliği olan kişi girişte orada çalışır; birden çoksa kendisi seçer, sunucu son kullanılanı tahmin etmez. Seçim **üyelik** adlandırır ve kişinin o andaki listesinde aranır.
- Süresi geçmiş satırlar girişte ve çıkışta silinir; ayrı bir iş yoktur.
- **Oturum ile kişinin buluştuğu tek yer** `src/session.ts` içindeki `personOf`'tur; ikisini bağlayacak denetim (A1-03b) oraya konur.
- Portların reddi "veritabanı cevap vermedi" demektir (503) ve hiçbir zaman "oturum yok" değildir.

### Audit olayları: sıra ve yazılamazsa ne olur

| Olay | Sıra | Yazılamazsa |
|---|---|---|
| `auth.sign_in` `succeeded` | oturum satırı → **tek transaction** (temizlik, aktif tenant, olay) → cookie | oturum bitirilir, 503, cookie yok, kimsenin hanesine yazılmaz |
| `auth.session_revoked` (`session_limit`) | aynı transaction | aynısı; yer açmak için bitirilen eski oturum geri gelmez |
| `auth.sign_in` `failed` (`bad_credentials`, `user_disabled`) | ret → olay → 401 | 401 kalır, `audit-failed` satırı |
| `auth.sign_in` `denied` (`rate_limited`) | bir sınırın bir penceredeki **ilk** reddi | 401 kalır, `audit-failed` satırı |
| `auth.sign_out` | oturum biter → **tek transaction** (satır, olay) → cookie temizlenir | çıkış geçerlidir (200), `audit-failed` satırı |
| `auth.active_tenant_changed` | **tek transaction** (denetim, seçim, olay) | geri alınır, 503, eski tenant kalır |

COMMIT'in sonucu bilinmiyorsa (bağlantı koptu) giriş yine 503'tür ve oturum bitirilir; `succeeded` olayı yazılmış olabilir. Olaylar kişi kimliği ve ağ önekini taşır; adres, e-posta ve hangi tenant'ın seçildiği yazılmaz.

## Sınırlar, düz sözlerle

Hepsi süreç başınadır, 15 dakikalıktır ve bellektedir.

| Sınır | Sayı | Aşılınca |
|---|---|---|
| başarısız giriş: istemci+adres / adres / istemci | 10 / 100 / 50 | sıradan 401, parola denetlenmez |
| **başarılı** giriş: kişi / istemci | 20 / 100 | sıradan 401, parola denetlenmez |
| bir istemcinin aynı anda süren veya bekleyen denemesi | 2 | üçüncüsü hemen 503; özet kuyruğunda yer almaz, sayılmaz |
| bir kişinin yaşayan oturumu | 10 | yeni giriş en eskisini bitirir |

- **İstemci**, güvenilen proxy'nin ardından çözülmüş adrestir; IPv6'da /64. Aynı ofisteki herkes (tek dış adres) bir istemcidir: aynı anda üçüncü kişi "meşgul" cevabı alıp yeniden dener.
- **Adresinizi bilen biri ne yapabilir:** on istemciden onar yanlış parolayla girişinizi 15 dakika kapatabilir, sonra yeniden. Açık oturumlarınız çalışmayı sürdürür. Yanlış parolalar başarılı giriş hakkınızı tüketmez. Aynı ofisten biri sizi o ofisten girişte tek başına kilitleyebilir.
- **Parolanızı bilen biri** 10 yeni girişle bütün eski oturumlarınızı bitirebilir (her biri kaydedilir).
- **Süreç yeniden başlayınca bütün sayaçlar sıfırlanır:** kilitler de, sınırlar da. Birden çok süreçte her sayı süreç sayısıyla çarpılır; oturum sayısı (10) veritabanındadır ve çarpılmaz.
- **Parola sıfırlama yoktur:** unutan kişiye yeni parola verilemez. **İkinci adım (MFA) yoktur.**
- Aynı tarayıcıdan yeniden giriş yeni bir oturum açar; eskisi, cookie'si kaybolduğu için kullanılamaz ve süresi dolunca ya da ona sıra gelince biter.

## Giriş (`AuthPort`)

Karar, advisory tablosu, sınırlar: [ADR-0026](../../docs/decisions/adr/0026-auth-trial-result.md).

```ts
import { createBetterAuthPort } from '@aibos/identity/better-auth'; // yalnız apps/server

const auth = await createBetterAuthPort(authDb, authSettings(config)); // süreç başına bir kez
const result = await auth.signIn({ email, password, clientIp }, (why) => …); // ret nedenini söylemez; `why` yalnız audit içindir
const session = await auth.verifySession(cookieHeader); // her istekte; önbellek yok
const userId = session && (await resolveUser(authDb, session));
```

- **Reddedilen promise "giriş yok" demek değildir:** veritabanı cevap vermedi demektir. `null` ve `{ ok: false }` yalnız gerçek rettir. `AuthBusyError` (`UNAVAILABLE`): aynı anda çok fazla parola denetleniyor veya bu istemcinin iki denemesi sürüyor; sonra yeniden denenebilir.
- **Gönderilmeyen giriş geri alınır:** cookie'leri gönderemeyecek olan çağıran `result.takeBack()` çağırır; oturum biter ve başarı sayılmaz. `result.endedSessions`, yer açmak için bitirilen oturumlardır.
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
