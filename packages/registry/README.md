# @aibos/registry

Bir HTTP route yalnız `defineRoute` ile tanımlanır. Sunucu (`apps/server`) başka hiçbir yoldan route kabul etmez; `fastify.get` gibi bir kayıt açılışı durdurur.

```ts
defineRoute({
  id: 'sample.account.read',
  method: 'GET',
  path: '/api/v1/accounts/:accountId',
  access: { kind: 'tenant', permission: 'sample.account.read' },
  params: z.strictObject({ accountId: z.uuid() }),
  resourceIds: [{ in: 'params', field: 'accountId' }],
  response: z.strictObject({ name: z.string() }),
  handler: async ({ ctx, db, input }) =>
    db.withTenantTx(ctx, (tx) => findAccount(tx, input.params.accountId)),
});
```

## Erişim

| `access` | Kim çağırır | Handler'ın aldığı (`input` ve `requestId` dışında) |
|---|---|---|
| `{ kind: 'public', reason }` | herkes; `reason` boş olamaz | — |
| `{ kind: 'session' }` | oturumu olan kişi; tenant verisi yok | `session` |
| `{ kind: 'tenant', permission }` | aktif tenant'ta izni olan üye | `ctx`, `db` |

## Şemalar

- `params`, `query` ve `body` en üst düzeyde bir `z.strictObject`'tir: union veya dizi gövde yoktur.
- Her nesne `z.strictObject`'tir; `z.object`, `looseObject`, `record`, `any`, `unknown` tanım anında reddedilir.
- Response şemasında `transform`, `pipe`, `default`, `catch`, `coerce`, `refine`, `superRefine` ve `overwrite` (`trim`, `toLowerCase` dahil) yoktur. Şemaya uymayan cevap (fazla alan dahil) hiçbir parçası gönderilmeden 500 `INTERNAL` olur.
- Çağıranı gösteren adlar girdi olamaz: `tenant`, `actor`, `user`, `onBehalfOf` ve bunların `Id`, `Uuid`, `Identifier`, `Ref`, `Key` ekli halleri (büyük/küçük harf ve ayırıcı fark etmez, iç içe alanlar dahil). Başka bir kullanıcıyı gösteren alan başka ad alır (ör. `memberUserId`). Bu yalnız yazar hatasına karşı bir korumadır: **tenant izolasyonu alan adına bağlı değildir**, veritabanı tenant'ı yalnız sunucunun verdiği bağlamdan alır.
- Kayıt kimliği gibi görünen her girdi `resourceIds` içinde yazılır. **Ne tanınır:** adı `id`, `…Id`, `…_id`, `…Ids` olan alanlar; ve şemanın bir düğümünde (union, tuple, lazy, pipe hedefi, dizi elemanı, template literal dahil) UUID doğrulayan alanlar: `z.uuid()`/`z.guid()` veya UUID biçimli tek bir `regex`/format denetimi.
- **Ne tanınmaz (sessizce kabul edilir):** yalnız `refine`, `superRefine` veya `z.custom` içinde denetlenen UUID, `transform` sonucunda ortaya çıkan UUID, UUID'ye benzemeyen biçimde yazılmış bir desen ve handler'da denetlenen metin. Böyle bir alan kayıt kimliğiyse adı `…Id` yapılır veya şema `z.uuid()` kullanır; aksi halde çapraz tenant testleri (A1-09) onu görmez.
- Kayıt kimliği olmayan UUID (ör. idempotency anahtarı) gerekçesiyle `notRecordIds` içinde yazılır: `[{ in: 'body', field: 'requestKey', reason: 'idempotency key' }]`. Gerekçede görünür bir harf veya rakam bulunur; `pnpm routes:list` bunu yazdırır.

## Cookie, başlık ve istemci adresi

Üçü de yalnız route bildirirse handler'a verilir; bildirilmeyen hiçbir şey görünmez.

| Alan | Handler'ın aldığı | Kural |
|---|---|---|
| `cookies: ['session']` (boş liste reddedilir) | `cookies.set(değerler, geriAl)`, `cookies.clear(değerler)` | giriş portunun verdiği `Set-Cookie` metinleri; sunucu onları **yalnız cevap şemasından geçtikten sonra**, olduğu gibi gönderir. Hata, ret veya şemaya uymayan cevap cookie taşımaz. Cookie gönderilmezse (hata, şemaya uymayan cevap, süresi dolduktan sonra gelen başarı) sunucu `geriAl`'ı bir kez çağırır. Ham response hiçbir handler'a verilmez |
| `headers: ['if-match']` | `headers['if-match']` | küçük harfle, adıyla. Reddedilenler: `cookie` (`cookies` olmadan), `authorization`, yönlendirme başlıkları (`x-forwarded-*`, `forwarded`, …), tenant, aktör veya kullanıcı adı taşıyanlar |
| `clientAddress: true` | `clientAddress` | güvenilen proxy'lerin ardından çözülmüş adres; istemcinin yazdığı `X-Forwarded-For` değil |

**`reads: true`**: `GET` olmayan ama yalnız okuyan `tenant` route'u (arama). Okuma izni alır (yoksa sunucu başlamaz) ve route sızıntı kapısı onu okuma gibi yargılar: herhangi bir yazma ihlaldir. İzin adları [katalogdadır](../../docs/security/PERMISSION_CATALOGUE.md).

**`endsSession: { reason }`**: oturumun dakikalık istek sınırından tek muafiyet. Yalnız `access: session` ve `cookies: ['session']` taşıyan `DELETE` route'unda ve gerekçesiyle kabul edilir; `pnpm routes:list` gösterir. Cookie bildirmek kendi başına muafiyet vermez.

## Handler kuralları

- **Tenant ve aktör asla istekten gelmez.** Yalnız `ctx`'ten gelir; handler bildirilmemiş başlık görmez.
- `ctx`, `TenantContextResolver`'dan gelir; o, composition root'un güvenilen kodudur ve yalnız kullanılan `Db` için `issueTenantContext`'in verdiği bağlamı döndürmelidir (guard bunu doğrulayamaz; veritabanı başkasını reddeder).
- `db.withTenantTx(ctx, …)`'i handler açar, istek başına **bir kez**. Handler süresi tek transaction'ın sınırına göre hesaplanır.
- **Eşzamanlı sorgu veya servis çağrıları `Promise.all` ile** çalıştırılır; ikisini başlatıp sırayla `await` etmek yasaktır.
- **Transaction içinde dış servis veya model çağrısı yapılmaz.**
- Gate hataları yakalanmaz: sunucu onları eşler (503 veya 500). İstemciye söylenecek hata `AppError` ile verilir.
- Handler çağrıldıktan sonraki hiçbir 503 `Retry-After` taşımaz: ne yapıldığı bilinmez. Süre aşılınca handler durdurulmaz; veritabanı işini transaction sınırı bitirir, transaction dışındaki yan etkiler bunu hesaba katar.

## Route'u sunucuya eklemek

Route dizisi `apps/server/src/routes.ts` içindeki `routePackages` listesine paket olarak eklenir (A3-01'e kadar). `pnpm routes:list` sonucu gösterir. Geçici politika (A2-03'e kadar) üye iznini kullanan `GET` dışı bir route ile açılmaz. Başlık veya çerez gibi yeni ihtiyaçlar route sözleşmesine eklenir; sunucuya hook eklenemez.

Her yeni route, iki-tenant sızıntı kapısı için bir **fixture** ister; yoksa `pnpm test:leak:routes` kırmızıdır. Nasıl yazılacağı: [sızıntı kapısı README, "Route kapısı"](../testing/src/leak-gate/README.md#route-kapısı-t3-t6-t8).
