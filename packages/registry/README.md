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

- Her nesne `z.strictObject`'tir; `z.object`, `looseObject`, `record`, `any`, `unknown` tanım anında reddedilir.
- Response şemasında `transform`, `pipe`, `default`, `catch` ve `coerce` yoktur. Şemaya uymayan cevap (fazla alan dahil) hiçbir parçası gönderilmeden 500 `INTERNAL` olur.
- `tenantId`, `actorId`, `userId` adlı girdi (alt çizgili ve çoğul halleri dahil) tanımlanamaz. Başka bir kullanıcıyı gösteren alan başka ad alır (ör. `memberUserId`).
- Kayıt kimliği gibi görünen her girdi (`id`, `…Id`, `…_id`, `…Ids` veya UUID biçimi) `resourceIds` içinde yazılır.

## Handler kuralları

- **Tenant ve aktör asla istekten gelmez.** Yalnız `ctx`'ten gelir; handler başlıkları görmez.
- `db.withTenantTx(ctx, …)`'i handler açar, istek başına **bir kez**. İstek süresi tek transaction'ın sınırına göre hesaplanır (transaction sınırı + 15 sn).
- **Eşzamanlı sorgu veya servis çağrıları `Promise.all` ile** çalıştırılır; ikisini başlatıp sırayla `await` etmek yasaktır.
- **Transaction içinde dış servis veya model çağrısı yapılmaz.**
- Gate hataları yakalanmaz: sunucu onları eşler (503 veya 500). İstemciye söylenecek hata `AppError` ile verilir.
- Süre aşılınca istemci 503 alır ama handler durdurulmaz: veritabanı işini transaction sınırı bitirir. Transaction dışındaki yan etkiler bunu hesaba katar.
