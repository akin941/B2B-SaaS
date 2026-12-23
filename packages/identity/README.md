# @aibos/identity

Kişiler (`app.app_user`) ve üyelikler (`app.membership`). Karar ve kabul edilen sınırlar: [ADR-0025](../../docs/decisions/adr/0025-pre-login-database-role.md).

| Fonksiyon | Neyle çalışır |
|---|---|
| `findUserByIdentity`, `findUserByEmail`, `createUser` | `AuthTx`; kimsenin adlandırılması gerekmez |
| `linkIdentity`, `setUserStatus` | `AuthDb`; kendi transaction'ını o kişi için açar, çünkü veritabanı başkasını değiştirmez |
| `listMembershipsForUser` | `AuthDb`; yalnız etkin kişi, etkin tenant, etkin ve `internal` üyelik |
| `createMembership`, `setMembershipStatus` | `TenantTx`; üyelik silinmez, `inactive` olur |

- **E-posta yalnız ASCII'dir.** ASCII dışı karakter, küçük harfe çevrilmeden **önce** reddedilir (`VALIDATION_FAILED`): Kelvin işareti (U+212A) küçük harfte sıradan `k` olur ve başkasını buldurur. Uluslararası alan adı ASCII biçimiyle (`xn--…`) yazılır. Veritabanı aynı kuralı `CHECK` ile uygular.
- **Posta her zaman kayıtlı adrese gönderilir**, kullanıcının yazdığına değil.
- `toLocaleLowerCase` ve `toLocaleUpperCase` bu pakette yasaktır (ESLint): Türkçe locale `I`'yı `ı` yapar.
- `createMembership` bir kişi kimliğinin var olup olmadığını söyler; davet akışı gelene kadar kabul edilmiştir.
