# 09 — Integration Hub, MCP ve marketing/support referans repoları

- Araştırma tarihi: 2026-12-22
- Durum: **Proposed** (hiçbiri Accepted değil; proje sahibinin onayını bekler)
- Yöntem: shallow `git clone` (blob filter + sparse checkout), LICENSE ve kaynak dosyaları okundu; hiçbir kod çalıştırılmadı/kurulmadı. Klonlar iş bitince silindi.
- İşaretler: **[V]** = [VERIFIED] (kaynakta bizzat okundu), **[U]** = [UNVERIFIED] (ikincil kaynak, çıkarım veya kontrol edilmedi). "Öneri" ile başlayan bölümler bu notun yazarının görüşüdür.
- Lisans yorumları hukuki görüş değildir; dağıtımdan önce avukat teyidi gerekir.

## 0. İncelenen sürümler

| Kısa ad | Repo | Commit (HEAD, tarih) | Son sürüm tag'i |
|---|---|---|---|
| nango | NangoHQ/nango | b3469ee1a278e177f683e6d5c4ff83adc4f211da (2026-12-22) | v0.72.10 |
| ap | activepieces/activepieces | 594d9514c3824392f64a1fa4a196c52860dbdf07 (2026-12-22) | 0.95.0 (root package.json 0.96.0) |
| mcp-ts | modelcontextprotocol/typescript-sdk | be37b5cdb5842d3ba256162956489f1fdc06ab3a (2026-12-18) | 2.6.0 (npm, 2026-12-17) |
| mcp-spec | modelcontextprotocol/modelcontextprotocol | fb2bcf7ed6be7c262d60b4323690b08d08b8c1ad (2026-12-21) | spec 2026-07-28 |
| postiz | gitroomhq/postiz-app | 7b6de2d240ac9d3b5e081bb5e28b5077a8ebb3f1 (2026-12-22) | v2.30.0 |
| mautic | mautic/mautic | 35feb4251aef5cc3758da165cf05e0495bd9f4fb (2026-12-22) | 7.3.0 |
| seonaut | StJudeWasHere/seonaut | a67387fe63a291be2ba49dd02399f20e453eb8b5 (2026-10-08) | semver tag bulunamadı |
| matomo | matomo-org/matomo | b20f0d204cd48e848f5246b1d285380ea6c8629c (2026-12-22) | 6.0.1 (HEAD 6.2.0-alpha) |
| listmonk | knadh/listmonk | 1c53af73702547ed11ece6f0fa71cc7aab85772d (2026-12-18) | v6.2.0 |
| chatwoot | chatwoot/chatwoot | d372548ec7fdbe71ca9a31fa50513a2578a28e39 (2026-12-18) | v4.21.0 |
| documenso | documenso/documenso | 9ffe6f6dddc080e511b3dfac22e9de7f7d1f28b5 (2026-12-18) | v2.23.1 |
| n8n | n8n-io/n8n | 03d8a1e90ad7dc0e6268ccffdc9a7a93b41fb5d9 (2026-12-22) | n8n@3.8.0 |
| airbyte | airbytehq/airbyte | 260041ce3d9ebe510fca6ab970cbd1c98fce86be (2026-12-21) | — |
| composio | ComposioHQ/composio | 6f333e3d67e715e1a7d30db18c7d914a78818aa8 (2026-12-21) | — |

Tag'ler `git ls-remote --tags` ile alındı [V]. Tag'lerin yayın tarihleri ve release notları incelenmedi [U].

## 1. Verdict tablosu

| Repo | Lisans [V] | Verdict | Gerekçe |
|---|---|---|---|
| NangoHQ/nango | Elastic License 2.0 (ELv2), tüm repo; `ee` dizini yok, license-key kapıları var | **NOT RECOMMENDED** (ürüne gömme) / yalnız mimari referans; SaaS'ta ileride ticari sözleşmeyle PoC olabilir | Free self-host yalnız Auth+Proxy; syncs, webhooks, triggers, tool calls, MCP, RBAC, audit Enterprise. On-prem dağıtım için ticari lisans şart |
| activepieces/activepieces | MIT + `packages/ee/` ve `packages/server/api/src/app/ee/` ticari | **ARCHITECTURAL REFERENCE** (ek olarak seçilmiş MIT piece kodunu kopyalamak için PoC) | Connector sözleşmesi çok iyi referans; platformu gömmek ayrı servis + embedding ticari |
| modelcontextprotocol/typescript-sdk | Apache-2.0 (yeni katkılar) + MIT (eski); npm v2 paketleri Apache-2.0 | **ADOPT** | Resmi SDK, izinli lisans; spec 2026-07-28 stateless |
| gitroomhq/postiz-app | AGPL-3.0 | **ARCHITECTURAL REFERENCE** | Kod alınamaz; Temporal + Elasticsearch on-prem için ağır |
| mautic/mautic | GPL-3.0-or-later | **ARCHITECTURAL REFERENCE** (+ müşterinin mevcut Mautic'ine connector) | PHP; dağıtımda copyleft |
| StJudeWasHere/seonaut | MIT | **ADOPT SELECTED COMPONENTS** (kural listesi/issue modelini TypeScript'e port) | İzinli lisans; Go + MySQL olduğu için servis olarak almak gereksiz maliyet |
| matomo-org/matomo | GPL-3.0+; `matomo.js` BSD-3-Clause | **ARCHITECTURAL REFERENCE** + müşteri "connect your Matomo" connector'ı | Analytics motorunu yeniden yazma; PHP/GPL gömme |
| knadh/listmonk | AGPL-3.0 | **ARCHITECTURAL REFERENCE** (+ opsiyonel connector) | Küçük, temiz; ama AGPL |
| chatwoot/chatwoot | MIT + `enterprise/` ticari | **ADOPT SELECTED COMPONENTS** (yalnız MIT kısmından tasarım/port) + connector | Inbox/channel modeli en iyi referans; Ruby, bizim stack değil |
| documenso/documenso | AGPL-3.0 + `packages/ee` ticari | **DEFER** (e-signature modülü gelince: connector veya ticari lisans) | Proprietary ürüne gömmek Enterprise lisans ister |

## 2. Nango

### 2.1 Lisans
- `LICENSE`: ELv2. [V] Kısıtlar: (a) yazılımın özelliklerinin "substantial set"ini kullanıcılara açan hosted/managed service olarak sunulamaz; (b) license key işlevi taşınamaz/devre dışı bırakılamaz, key ile korunan işlev kaldırılamaz; (c) notice'lar korunur ve alıcıya lisans metni verilir. [V]
- SaaS etkisi: Hub'ı yalnız kendi ürünümüzün iç altyapısı olarak kullanmak (a) kapsamında tartışmalı bir gri alandır; müşteriye "kendi connection/sync/proxy'ni yönet" tipi yüzey açmak riski büyütür. [U — hukuki yorum]
- On-prem etkisi: ELv2 dağıtıma izin verir, ama enterprise özellikler için license key gerekir; `NANGO_ENTERPRISE` env'ini elle açarak özellik açmak (b) maddesine aykırı olabilir. [U]

### 2.2 Ücretsiz / ücretli
`docs/guides/platform/self-hosting/self-hosting.mdx` [V]:
- Free self-hosted: "hobby projects" için; **API Auth ve Proxy** var. **Yok:** syncs, tool calls, webhooks, triggers, pre-built functions, Agent sessions (MCP), RBAC, MFA, audit trail, OpenTelemetry export, branding.
- Aynı sayfa: self-hosted instance tek organizasyon içindir; hesaplar arası ayrım güvenlik sınırı olarak "designed or hardened" değildir.
- Enterprise (BYOC veya Self-Managed/Helm): sabit yıllık lisans + Cloud kullanım ücretinin bir kısmı; fiyat public değil.
- Cloud fiyatları (https://nango.dev/pricing, 2026-12-22 okuması): Free (10 connection), $50/ay pay-as-you-go, Growth +$450/ay, connection başına $0.29/ay; self-host yalnız Enterprise. [V — vendor sayfası]

### 2.3 Gerekli servisler
- Free compose (`docker-compose.yaml`): nango-server + Postgres + Redis; Elasticsearch opsiyonel (log). [V]
- Enterprise mimari: Server, Orchestrator, Jobs, Runner, Persist (her biri öneri 1 CPU/2 GB) + Postgres (8 GB) + Redis + Elasticsearch + object storage. [V] On-prem her müşteri için bu maliyet küçük ekip açısından ağır (öneri).

### 2.4 Credential saklama
- AES-256-GCM, 12-byte IV, auth tag (`packages/utils/lib/encryption.ts`). [V] KMS ile envelope encryption: `packages/kms/lib/envelope.ts` (AWS/GCP/Azure KMS). [V]
- `EncryptionManager.shouldEncrypt()`: key yoksa credential **düz metin** saklanır (`packages/shared/lib/utils/encryption.manager.ts`). [V] Bizim tasarımda fail-closed olmalı.
- Docs: connection credentials GCM; "connection configuration" ve metadata yalnız storage-level (`docs/guides/platform/security.mdx`). [V]

### 2.5 Token lifecycle (kopyalanmaya değer tasarım)
`packages/shared/lib/services/connections/credentials/refresh.ts`, `.../connections/utils.ts` [V]:
- Refresh margin 15 dk; başarısızlık cooldown 30 sn; art arda 4 gün başarısızlıkta `refresh_exhausted`.
- Redis lock `lock:refresh:{env}:{provider}:{connectionId}`, TTL 10 sn; lock sonrası credential tekrar okunur (double-check). Kod yorumu: multi-Redis'te distributed lock değildir.
- Docs: her access token en az 24 saatte bir refresh edilir (kullanılmayan refresh token iptalini önlemek için); başarısız/kurtarılan refresh için auth webhook (`docs/guides/auth/token-refreshing.mdx`). [V]

### 2.6 Catalogue, multi-tenant, webhook
- Catalogue: `packages/providers/providers.yaml` — declarative provider tanımları; ~1.800 `auth_mode` girişi (940 API_KEY, 337 OAUTH2, 128 OAUTH2_CC, 60 MCP_OAUTH2 ...). [V, grep sayımı]
- Multi-tenant: account → environment → integration → connection; connection tags/metadata ile bizim tenant/user eşlemesi yapılır. [U — model kodu tam okunmadı]
- Webhooks: provider başına routing dosyaları (`packages/server/lib/webhook/*-webhook-routing.ts`, Gmail Pub/Sub dahil). Dışarı giden webhook HMAC-SHA256 (`X-Nango-Hmac-Sha256`). [V]
- Sync: checkpoints, records cache (payload 30 gün), deletion detection (`docs/guides/syncs/`). [V — dosya varlığı ve security.mdx]

### 2.7 Gömülü mü, merkezi mi?
Öneri: **On-prem'e gömülmemeli.** Merkezi olarak yalnız SaaS tarafında kullanmak teknik olarak mümkün ama iki farklı token altyapısı (SaaS=Nango, on-prem=kendi) demektir; kaçınılmalı. On-prem müşteri token'larını bizim merkezi Nango'muzda tutmak veri yerleşimi vaadini bozar.

## 3. Activepieces

### 3.1 Lisans
- Root `LICENSE`: MIT; istisna `packages/ee/` ve `packages/server/api/src/app/ee`. [V]
- `packages/ee/LICENSE`: production kullanımı seat bazlı Enterprise lisans ister; dağıtım/satış yasak. [V]
- `ee` içinde [V, dizin listesi]: embed-sdk, managed-authn, signing-key, oauth-apps, global-connections, audit-logs, secret-managers, projects, scim, platform-webhooks, embed-subdomain, api-keys. Yani **embedding ve white-label ticari**. `shared`, `worker` paketlerinde de `ee` adlı alt klasörler var; bunlar root LICENSE'ın saydığı iki yolun dışında — kopyalamadan önce dosya bazında kontrol edilmeli. [V dizin / U yorum]
- Embed fiyatı: public sayfa güvenilir biçimde okunamadı; ikincil kaynaklar yıllık $36k tabanından söz ediyor. [U] (https://www.activepieces.com/blog/activepieces-embed-pricing-real-costs-in-2026)
- `packages/pieces/framework` dizininde ayrı LICENSE yok, npm paketi `license` alanı boş; root MIT kapsamındadır. [V] npm'deki yayın (0.32.0) repo'daki 0.45.0'ın gerisinde. [V]

### 3.2 Piece framework (connector sözleşmesi referansı)
`packages/pieces/framework/src/lib/` ve `packages/core/piece-types/src/lib/trigger.ts` [V]:
- Auth tipleri: secret text, basic, custom, OAuth2 (authUrl, tokenUrl, scope[], PKCE, grantType, discovery), OIDC. Bir piece birden çok auth method sunabilir.
- Trigger stratejileri: `POLLING | WEBHOOK | APP_WEBHOOK | MANUAL`; lifecycle `onEnable / onDisable / run / test / onHandshake / onRenew` (webhook yenileme cron'u — Gmail/Graph tipi süreli subscription için gerekli desen); `sampleData`, `outputSchema`.
- Action metadata: `ActionClassification = READ | SEARCH | WRITE | DESTRUCTIVE`, `Audience = human | ai | both`, `AiMetadata { description, idempotent }`. **AI tool gating için doğrudan alınacak fikir.**
- Versioning: `minimumSupportedRelease` / `maximumSupportedRelease` + `ContextVersion` geriye uyumluluk adaptörü.
- Polling helper + dedupe (`packages/pieces/common`, `server/api/src/app/trigger/dedupe-service.ts`).
- Community pieces dizini yaklaşık 750 girdi. [V, ls sayımı]

### 3.3 Flow engine, sandbox, credential
- Ayrı engine + worker + sandbox paketleri; `AP_EXECUTION_MODE`: unsandboxed, V8 code sandbox, process isolation (`isolate`) (`packages/server/sandbox/src/lib/`). Docs: multi-tenant için code sandbox, single-tenant için sandbox'sız öneriliyor. [V] (`docs/install/configure-operate/sandboxing.mdx`)
- Token refresh distributed lock ile (`app-connection.handler.ts`, 60 sn). [V]
- Credential şifreleme `helper/encryption.ts`: **AES-256-CBC** (auth tag yok). [V] Bizde GCM + AAD (tenant_id, connection_id) kullanılmalı.
- Zayıflık örneği: Slack piece `verify` imzayı `===` ile karşılaştırıyor ve bu fonksiyonda timestamp tazelik kontrolü yok (`packages/pieces/community/slack/src/index.ts:~185-194`). [V; başka katmanda replay kontrolü olup olmadığı U] → Community connector kodu **denetlenmeden kopyalanmamalı**; imza doğrulama platform katmanında merkezi olmalı.

### 3.4 Değerlendirme
Workflow builder referansı olarak değerli (waitpoints = durable pause/approval deseni). Platformu ürüne koymak: ek servisler + Node runtime'da üçüncü taraf kod yürütme + embedding lisansı. Öneri: sözleşme fikirlerini al, platformu alma.

## 4. MCP (spec + TypeScript SDK)

### 4.1 Lisans ve sürüm [V]
- Apache-2.0'a geçiş sürüyor; relicense onayı olmayan eski katkılar MIT (`LICENSE`). İkisi de proprietary dağıtıma uygun.
- v2 paketleri: `@modelcontextprotocol/{server,client,core}` 2.6.0 (Apache-2.0), 2026-07-27'de 2.0.0. v1 `@modelcontextprotocol/sdk` 1.32.3 (MIT) en az 6 ay bakım (`ROADMAP.md`; yani garanti edilen pencere ~2027-01'de doluyor). Yeni kod v2 ile yazılmalı.
- Framework adapter'ları: express, fastify, hono, node (`packages/middleware/`).

### 4.2 Spec 2026-07-28 — kırıcı değişiklikler [V]
(`docs/specification/2026-07-28/changelog.mdx`)
- Protokol **stateless**: `initialize` handshake ve `Mcp-Session-Id` kaldırıldı; her request version/capability taşır; `server/discover` zorunlu.
- SSE resumability kaldırıldı; HTTP+SSE transport Deprecated. Transportlar: **stdio** ve **Streamable HTTP**.
- Server→client istekleri yerine Multi Round-Trip (`resultType: "input_required"`); `requestState` client'tan geri döner → saldırgan girdisidir (SDK `createRequestStateCodec` HMAC sunar).
- Tasks core'dan extension'a taşındı. Roots, Sampling, Logging deprecated. Dynamic Client Registration deprecated → Client ID Metadata Documents.
- Deprecation penceresi en az 12 ay (yeni lifecycle policy).
- Stabilite yorumu (öneri): spec bir yılda büyük kırılma yaşadı; MCP tipleri domain modelimize sızmamalı, `McpConnectorAdapter` arkasında kalmalı. Legacy (2025-11-25) server'lar da desteklenmeli.

### 4.3 Authorization, annotations, elicitation [V]
- MCP server = OAuth 2.1 **resource server**; RFC 9728 Protected Resource Metadata zorunlu; client RFC 8707 `resource` parametresi göndermek zorunda; server audience doğrulamalı; **token passthrough yasak**; `iss` (RFC 9207) doğrulanmalı. STDIO'da bu akış kullanılmaz, credential env'den alınır.
- SDK: `requireBearerAuth` + `expectedResource` (ayarlanmazsa audience **karşılaştırılmaz** — bizde zorunlu) (`docs/serving/authorization.md`). Authorization Server yardımcıları `server-legacy`'ye donduruldu; ayrı IdP önerilir.
- Tool annotations: `readOnlyHint, destructiveHint, idempotentHint, openWorldHint`. Spec: güvenilir server'dan gelmedikçe **untrusted**. Yetki kararında kullanılamaz.
- Elicitation: form mode ile secret istemek yasak; hassas akışlar URL mode (tasarımı ileride değişebilir).
- Security Best Practices: confused deputy (per-client consent), SSRF (private IP blok, egress proxy), state handle hijacking, local server compromise, mix-up, scope minimization. (https://modelcontextprotocol.io/docs/tutorials/security/security_best_practices)
- SDK `docs/advanced/gateway.md`: discover sonucu cache'lenebilir ama **authorization context'ler arasında paylaşılmamalı**. Bu belge yalnız bağlantı optimizasyonudur; güvenlik gateway'i sağlamaz.

### 4.4 Multi-tenant "MCP Gateway"nin eklemesi gerekenler (öneri)
1. **Per-tenant server registry**: URL, transport, issuer, onaylayan admin, durum (pending/approved/suspended). Kullanıcı/AI kendi başına server ekleyemez.
2. **Tool allowlist + pinning**: her tool için `name + description + inputSchema` hash'i; `tools/list` değişirse tool karantinaya, admin diff onayı (tool poisoning / rug pull).
3. **Kendi risk sınıflandırmamız**: annotation'a güvenme; admin/registry `READ|WRITE|DESTRUCTIVE|EGRESS` atar; bilinmeyen = en yüksek risk.
4. **Credential isolation**: anahtar `(tenant, principal, server, issuer)`; token passthrough yok; token modele ve tool argümanlarına hiç girmez.
5. **SSRF/egress**: discovery dahil tüm istekler egress proxy/SSRF filtresinden; yalnız https; redirect'ler yeniden doğrulanır.
6. **stdio yasak (SaaS)**: tenant tarafından tanımlanan komut çalıştırılmaz. On-prem'de yalnız admin, imzalı/allowlist'li, container sandbox içinde.
7. **Output sanitization + limit**: boyut/tip limiti, schema doğrulama, HTML/markdown'da uzak resim ve link nötrleştirme, `resource_link` otomatik takip yok; çıktı `untrusted` etiketli.
8. **Tool adlarının namespace'lenmesi** (shadowing'e karşı `tenantServer.tool`); description'lar sistem prompt'una serbest metin olarak gömülmez, uzunluk sınırlı.
9. **Audit**: kim, hangi tenant, tool, argüman özeti/redacted hash, sonuç, onaylayan, taint durumu. **Rate limit ve kill switch** server/tool bazında.
10. **`requestState`** HMAC + principal + TTL bağlı; elicitation URL'leri domain gösterilerek ve allowlist ile.

## 5. Alternatifler (buy vs build)

| Ürün | Model (1-2 satır) | Kaynak |
|---|---|---|
| n8n | Sustainable Use License (fair-code): yalnız "internal business purposes"; dağıtım yalnız ücretsiz ve non-commercial. `.ee.` dosyaları Enterprise. **Ürüne gömme/dağıtma yok**; ayrı ticari "Embed" anlaşması gerekir. | repo `LICENSE.md` [V]; Embed şartları [U] |
| Composio | Repo (SDK/CLI) MIT; platform kapalı, self-host/VPC yalnız Enterprise. **Mayıs 2026 güvenlik olayı:** saldırgan iç araca girip credential sızdırdı (~%0,3 aktif bağlantı, 5.001 GitHub; 5.241 API key potansiyel). | repo LICENSE [V]; https://composio.dev/blog/composio-may-2026-security-incident [V vendor beyanı] |
| Pipedream Connect | Workday tarafından satın alındı (duyuru 2025-11); kapalı SaaS. Yol haritası belirsiz. | https://siliconangle.com/2025/11/19/workday-acquire-pipedream-extend-ai-agent-integrations-across-enterprise-apps/ ; kapanış ve ürün durumu [U] |
| Paragon | Ticari embedded iPaaS; on-prem yalnız Enterprise, lisans doğrulaması dışarı bağlanır (air-gapped seçeneği iddiası). | https://docs.useparagon.com/on-premise [U] |
| Merge | Kapalı unified API; linked account başına ücret ($650/ay 10 hesap iddiası); self-host bilinmiyor. | https://www.merge.dev/pricing/unified [U] |
| Apideck | Kapalı unified API, tüketici bazlı fiyat; on-prem kanıtı bulunamadı; "virtual webhooks" polling'dir. | https://www.apideck.com/pricing [U] |
| Airbyte (+embedded) | Repo ELv2; embedded ürün ticari. Veri hattı (ELT) odaklı, action/tool katmanı değil. | repo `LICENSE` [V]; embedded şartları [U] |

**Öneri:** V1'in ilk 3–5 connector'ı (central mailbox, delegated mailbox, takvim/dosya, bir mesajlaşma, generic MCP) için **build**. Buy, on-prem + proprietary dağıtım + veri yerleşimi üçlüsüyle uyuşmuyor ve credential deposunu üçüncü tarafa toplar. 20+ long-tail SaaS connector talebi doğarsa yalnız SaaS tarafında, opsiyonel bir `ConnectorProvider` adaptörü olarak yeniden değerlendirilir.

## 6. Fonksiyonel referanslar

### 6.1 Postiz (social scheduling) — AGPL-3.0 [V `LICENSE`]
- Lisans etkisi: değiştirilmiş sürümü ağ üzerinden sunmak kaynak açma yükümlülüğü doğurur; kodu/parçayı ürünümüze almak ürünü AGPL'e çeker. On-prem'de birlikte dağıtmak da AGPL yükümlülüğü getirir. API üzerinden ayrı, değiştirilmemiş servis olarak entegrasyon mümkün [U hukuk].
- Stack: TypeScript, NestJS + Prisma + Postgres, Redis, **Temporal** (kendi Postgres'i + Elasticsearch) (`docker-compose.yaml`). Aktif (HEAD bugün). [V]
- İncelenecek fikirler [V]:
  1. `social.integrations.interface.ts`: `IAuthenticator` + `ISocialMediaIntegration`; iki fazlı yayın `post → pending → checkPostStatus → finalizePost` ve idempotency sözleşmesi ("finalize sonrası asla tekrar `ready` dönme" — çift yayın önleme). `ProviderFeature.scopes` ile eksik scope → reconnect önerisi.
  2. `SocialAbstract.handleErrors` hata taksonomisi: `refresh-token | bad-body | retry | disconnect`; provider başına `maxConcurrentJob`.
  3. Integration başına refresh workflow; `Integration.refreshNeeded`, `inBetweenSteps` durumları; `@Tool` decorator ile provider metodunu AI tool'a açma.
- Dikkat: token şifreleme opsiyonel; `ENCRYPTION_PROVIDER` kapalıysa **düz metin** (`.env.example`). Post workflow dosyaları v1.0.1…v1.1.3 → durable workflow versioning maliyeti. [V]
- Entegrasyon: müşteri tarafı "mevcut Postiz'ini bağla" connector'ı düşük öncelik; modülü kendi Hub'ımız üzerinde yazmak daha mantıklı (öneri). Platform API erişim kuralları başka notun konusu.

### 6.2 Mautic — GPL-3.0-or-later [V `LICENSE.txt`]
- Etki: SaaS'ta dağıtım yoksa GPL kaynak açma tetiklenmez, ama on-prem paketine koymak/kodunu almak copyleft doğurur. Ayrı servis + HTTP API en temiz yol [U hukuk].
- Stack: PHP 8.4 (composer platform), Symfony tabanlı; son 7.3.0; aktif. [V / Symfony U]
- Fikirler [V dosya yapısı]:
  1. Campaign motoru: `Event` + `LeadEventLog` + `FailedLeadEventLog`; `Kickoff/Scheduled/Inactive/RealTime Executioner` ayrımı.
  2. `ChannelBundle/MessageQueue`: priority, attempts/maxAttempts, scheduled publish — kanal bağımsız gönderim kuyruğu.
  3. `IntegrationsBundle`: `ObjectMapping` + `FieldChange` + `SyncJudge` (BestEvidence / HardEvidence / FuzzyEvidence) ile iki yönlü sync conflict resolution; auth provider arayüzleri. **Bizim sync tasarımı için en değerli kısım.**
- Entegrasyon: mevcut Mautic kullanan müşteri için connector; sıfırdan tam marketing automation V1 kapsamı değil.

### 6.3 SEOnaut — MIT [V]
- Proprietary ürüne gömme/port serbest (notice koru).
- Stack: Go, MySQL 8.4; semver tag yok; son commit 2026-10-08 (düşük tempo, tek bakımcı izlenimi [U]). [V]
- Fikirler [V]: (1) sayfa bazlı `PageIssueReporter` ve crawl sonu `MultipageIssueReporter` ayrımı (`internal/issues/{page,multipage}`); (2) robots.txt ve sitemap checker'lı, rate'li crawler kuyruğu (`internal/crawler`); (3) saf fonksiyon + test'li kural seti (port etmesi kolay).
- Öneri: kuralları TypeScript worker'a port et. Crawler kullanıcı URL'si aldığı için **SSRF filtresi zorunlu**.

### 6.4 Matomo — GPL-3.0+ [V `LICENSE`, `LEGALNOTICE`]
- `matomo.js` tracker **BSD-3-Clause** (`js/LICENSE.txt`, dosya başlığı) [V]. Matomo markası tescilli; lisans marka hakkı vermez. [V]
- Stack: PHP (+ MySQL/MariaDB [U]); 6.x; çok aktif. [V]
- Fikirler [V dosya yapısı]: (1) ham log → periyodik **archive/rollup** tabloları (`ArchiveProcessor`, `ArchiveWriter`); (2) tracker request processor zinciri (`core/Tracker/RequestProcessor.php`) ile ingestion ayrımı; (3) plugin bazlı `RecordBuilder` metrik tanımı.
- Entegrasyon: **"Connect your Matomo" (Reporting API) yeniden yazmaktan açıkça daha mantıklı**; GA benzeri kaynaklar da aynı "analytics source" connector arayüzüne oturmalı. Kendi web analytics motorumuz V1 dışı.

### 6.5 listmonk — AGPL-3.0 [V]
- AGPL etkileri Postiz ile aynı; referans veya değiştirilmemiş ayrı servis.
- Stack: Go + Postgres tek binary; v6.2.0; aktif. [V]
- Fikirler [V]: (1) `Messenger` arayüzü `Name/Push/Flush/Close` (email + HTTP "postback" kanalı) — minimal channel abstraction (`internal/manager/manager.go`); (2) concurrency + message rate + **sliding window** gönderim limiti; (3) bounce işleme: POP mailbox + provider webhook'ları (SES, SendGrid, Postmark, Azure...) ve `bounce_type soft|hard|complaint`, `blocklisted` subscriber; `single|double` opt-in.
- Entegrasyon: opsiyonel connector. Kendi email marketing modülünde suppression/consent modelini buradan al.

### 6.6 Chatwoot — MIT + `enterprise/` ticari [V `LICENSE`, `enterprise/LICENSE`]
- `enterprise/` (Captain AI, SLA, custom roles, SAML, voice vb.) production'da abonelik ister; **kopyalanamaz**. Kalan kısım MIT: port/embed serbest.
- Stack: Rails + Vue, Postgres (pgvector), Redis, Sidekiq; v4.21.0; aktif. [V]
- Fikirler [V]:
  1. Polimorfik `Inbox → Channel::*` + `ContactInbox(source_id, hmac_verified)` — bir kişinin kanal başına kimliği; widget kimlik doğrulaması HMAC.
  2. `Reauthorizable` concern: eşik (2) kadar auth hatasında `reauthorization_required`, admin'e e-posta, `reauthorized!` ile temizleme. Bağlantı sağlığı için hazır desen (bizde durum Redis'te değil DB'de tutulmalı).
  3. `lib/safe_fetch.rb`: SSRF filtresi, max bytes, content-type allowlist, timeout — gelen ek/URL indirme için aynısı bizde olmalı. Ayrıca `AutomationRule` + pending execution.
- Entegrasyon: müşterinin mevcut Chatwoot'una connector mantıklı; support inbox V1'de yazılacaksa kendi `Conversation/Message/ContactIdentity` modelimiz ortak email/mesaj katmanının üstüne kurulmalı.

### 6.7 Documenso — AGPL-3.0 + `packages/ee` ticari [V]
- `packages/ee/LICENSE`: production için Enterprise aboneliği; FEATURES: billing, org auth portal, reauth (passkey/2FA), 21 CFR, email domains, **embed authoring & white label**, CSC signing. [V]
- Vendor docs (`apps/docs/content/docs/policies/licenses.mdx`): proprietary ürüne gömmek → Enterprise şart; yalnız API çağırmak uygulamamızı derivative yapmaz. [V — vendor yorumu]
- `apps/remix` `@documenso/ee` import ediyor [V] → community build'in `ee`'siz ayrıştırılması ayrıca doğrulanmalı. [U]
- Stack: TypeScript, Remix, Prisma, Postgres; v2.23.1; aktif. [V]
- Fikirler [V]: (1) `Envelope → EnvelopeItem → Recipient(token, signingOrder, role) → Field → Signature` + `DocumentAuditLog`; (2) job provider soyutlaması `local | bullmq | inngest` (on-prem için DB tabanlı default); (3) signing transport soyutlaması (`local` sertifika / Google Cloud HSM) ve `WebhookCall` teslimat kaydı.
- Not: Türkiye'de nitelikli e-imza (5070) ihtiyacı bu ürünle karşılanmış sayılmamalı. [U]

## 7. Sentez A — Connector Contract (Proposed)

```ts
ConnectorDefinition {
  // 1. Identity
  id, version (semver), minPlatformVersion, maxPlatformVersion?, displayName, category,
  kind: 'native' | 'mcp' | 'http-generic', deployment: ('saas'|'onprem')[]
  // 2. Auth
  authMethods[]: { type: 'oauth2_code_pkce'|'oauth2_client_credentials'|'api_key'|'basic'|'custom'|'mcp_oauth',
                   authorizationUrl, tokenUrl, revokeUrl?, issuer, pkce, extraParams,
                   appOwnership: 'platform_app'|'tenant_app' }   // on-prem'de genellikle tenant_app
  principalTypes: ('tenant_service'|'user_delegated')[]
  // 3. Scopes
  scopes[]: { id, reason_tr, requiredFor: capabilityId[], sensitivity }   // incremental consent
  // 4. Capabilities
  actions[]:  { id, input: ZodSchema, output: ZodSchema,
                effect: 'read'|'search'|'write'|'destructive',
                egress: 'none'|'tenant_internal'|'external',
                idempotency: 'natural'|'key'|'none', reversible: boolean,
                audience: 'human'|'ai'|'both', requiredScopes[], timeoutMs }
  triggers[]: { id, strategy: 'poll'|'webhook'|'app_webhook'|'push_subscription',
                onEnable, onDisable, renew?, handle, dedupeKey(event), outputSchema }
  syncs[]:    { id, objectType, mode: 'full'|'incremental', cursorSchema, deletionDetection,
                schedule, backfillWindow }
  // 5. Policies
  webhook: { verify: 'hmac_sha256'|'jwt_jwks'|'token', headerNames, toleranceSec, handshake? }
  rateLimit: { scope: 'app'|'tenant'|'connection', limits[], retryAfterHeader, concurrency }
  egressHosts[]                      // bu connector'ın çağırabileceği host allowlist'i
  dataClassification: { contentTrust: 'untrusted', piiLevel, retentionDays }
  // 6. Ops
  health(ctx), errorMap(response) -> ConnectorError, fixtures: { recorded responses, webhook samples, replay }
}
```

**Connection (runtime kaydı):** `id, tenant_id, connector_id+version, principal_type, owner_user_id (delegated ise zorunlu, central ise null), mailbox/account_identifier, granted_scopes, credential_ref, status, access_expires_at, last_refresh_ok/fail_at, refresh_fail_count, last_health_at, created_by`.

**Durum makinesi:** `pending_auth → active → (degraded ↔ active) → reauth_needed → active`; her durumdan `revoking → revoked`; `suspended` (admin/kill switch). `invalid_grant` → hemen `reauth_needed`; 5xx/ağ → `degraded` + backoff; kalıcı eşik → `reauth_needed`. Disconnect: trigger/subscription kapat → provider revoke → credential crypto-delete → sync verisi retention kuralı → audit. Kullanıcı pasifleşince delegated connection'ları otomatik revoke.

**Credential storage:** ayrı tablo; envelope encryption (AES-256-GCM, AAD = tenant_id+connection_id, `key_version`); KEK SaaS'ta KMS, on-prem'de dosya/env anahtarı (rotation + backup prosedürü); **anahtar yoksa başlama (fail-closed)**; plaintext yalnız Hub process'inde; API/log/model hiçbir zaman token döndürmez (Composio'nun olay sonrası aldığı önlem de bu).

**Refresh:** expiry − 15 dk; connection başına PostgreSQL row lock (`SELECT … FOR UPDATE`) veya advisory lock + double-check (ek Redis gerekmez); rotating refresh token atomik yazılır; kullanılmayan token'lar için periyodik refresh.

**Cursor/idempotency:** cursor yalnız batch başarıyla commit edildiğinde aynı transaction'da ilerler; `UNIQUE(connection_id, external_id)` upsert; webhook inbox `UNIQUE(connection_id, delivery_id)`; yazma action'larında `idempotency_key` + outbox; "outcome unknown" durumunda körlemesine retry yok (Postiz finalize sözleşmesi).

**Webhook:** raw body üzerinde merkezi doğrulama, constant-time karşılaştırma, timestamp toleransı + replay dedupe, önce inbox'a yaz sonra 2xx, işleme async; tenant eşlemesi payload'a güvenerek değil kayıtlı subscription üzerinden.

**Error taxonomy:** `auth_expired | auth_revoked | scope_missing | rate_limited(retryAfter) | transient | provider_down | invalid_input | not_found | conflict | permission_denied | outcome_unknown | policy_blocked`; her biri için retry/UI davranışı platformda tanımlı.

**Email kimlik modelleri:** (1) `tenant_service`: şirket/agent mailbox'ı (shared mailbox veya servis hesabı); erişim şirket içi role/capability ile; admin kurar; agent "kendi adına" yazar. (2) `user_delegated`: her kullanıcının kendi mailbox'ı; yalnız sahibinin oturumu/onaylı delegasyonu bağlamında okunur; başka kullanıcıya veya tenant-geneli RAG index'ine varsayılan olarak **akmaz**; agent gönderimi kullanıcının onayıyla. İki model ayrı connection, ayrı yetki yolu; hiçbir fallback birinden diğerine geçmez. Domain-wide delegation / app-only erişim kuralları platform API notunda doğrulanmalı [U].

**Connector → AI tool (güvenli):** tool'lar registry'den otomatik üretilmez, **açık allowlist** ile (tenant × rol × agent × action); effective permission = kullanıcı yetkisi ∩ agent yetkisi ∩ connection scope; `connection_id`/tenant model argümanı değildir, server context'ten gelir; input Zod ile doğrulanır; `write/destructive/external egress` → Approval Queue (onaylanan argümanların hash'i yürütülenle aynı olmalı); çıktı `untrusted` zarfı ve provenance ile döner.

## 8. Sentez B — OAuth/token lifecycle: build vs adopt (V1)

**Öneri: kendi ince modülümüzü yaz (build), protokol için izinli kütüphane kullan.**
- `openid-client` 6.9.1 (MIT, 2026-11-20) veya `oauth4webapi` 3.8.9 (MIT); `arctic` 3.7.0 (MIT) daha dar alternatif. [V npm registry]
- Nango: on-prem'de gerekli özellikler Enterprise lisansta, ELv2 kısıtı, ek servisler. Free sürüm (Auth+Proxy) tek başına kullanılabilir ama hobby konumlandırması, tenant güvenlik sınırı olmaması ve webhooks/syncs'in yokluğu nedeniyle ticari temel olamaz.
- Kapsam: authorization code + PKCE, state/issuer doğrulama, refresh+lock, revoke, reauth durumu, envelope encryption, health. Provider tanımları declarative (Nango'nun `providers.yaml` **fikri**; dosyanın kendisi ELv2, kopyalanmaz).
- Maliyet: asıl yük OAuth kodu değil, provider başına app review/verification ve edge-case'ler; bu "buy" ile de kısmen kalır. [U]
- PoC önerisi: bir Google + bir Microsoft mailbox (iki principal type) ile refresh, revoke, rotating token, webhook renewal, cursor kurtarma testleri.

## 9. Sentez C — Prompt injection savunma modeli (mimari kontroller)

Dayanaklar:
- Lethal trifecta: private data + untrusted content + external communication bir arada olmasın (https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/) [V]
- Meta "Agents Rule of Two": bir session'da en fazla ikisi: untrusted input / hassas veri / state değiştirme veya dış iletişim; üçü gerekiyorsa insan onayı veya yeni context (https://ai.meta.com/blog/practical-ai-agent-security/) [V]
- CaMeL (privileged + quarantined LLM, data-flow policy) — "Defeating Prompt Injections by Design" [U: ikincil özet; AgentDojo'da 77% vs 84% görev başarısı iddiası]
- "Design Patterns for Securing LLM Agents against Prompt Injections" https://arxiv.org/abs/2506.08837 [V yalnız abstract]
- OWASP Top 10 for Agentic Applications 2026, ASI01 Agent Goal Hijack https://genai.owasp.org/top-10-for-agentic-applications-2026/ [U]

Kontroller (öneri; prompt ifadesi güvenlik sınırı sayılmaz):
1. **Policy Enforcement Point modelin dışında**: her tool call server'da yetki + tenant + taint + effect kontrolünden geçer.
2. **Taint tracking**: her içerik parçası `provenance {source, connection, trust}` taşır; email, belge, web, MCP sonucu, webhook payload = untrusted. Taint run'a, çıktıya, özetlere, memory ve RAG chunk'larına yapışır (yapışkan; model "temizleyemez").
3. **Privilege separation**: untrusted içeriği okuyan quarantined model tool'suz, yalnız şemalı (enum/tarih/sayı/ID) çıktı verir; planlayan model ham metni görmez veya gördüğü an run "tainted" moda düşer.
4. **Rule of Two kapısı**: tainted run'da `write/destructive/external` action'lar otomatik çalışmaz → Approval Queue; bazıları tamamen kapalı (izin/kullanıcı değişikliği, silme, ödeme).
5. **Argüman bağlama**: alıcı adresi, URL, IBAN gibi sink argümanları yalnız trusted kaynaktan (kullanıcı girdisi, CRM kaydı, allowlist) gelebilir; untrusted'dan türemişse onayda kırmızı işaretlenir.
6. **Onay ekranı**: tam argümanlar, alıcılar, ekler, kaynak (hangi e-posta tetikledi); onay hash'e bağlı ve tek kullanımlık.
7. **Egress kontrolü**: connector başına host allowlist + SSRF-safe proxy; agent'a genel `http_fetch` yok; model çıktısındaki uzak resim/link otomatik yüklenmez (CSP) — markdown ile veri sızdırma kapanır.
8. **Action allowlist + bütçe**: agent başına tool listesi, run başına çağrı/alıcı/veri hacmi limiti, anomali durdurma, kill switch.
9. **Memory write kapısı**: tainted içerik kalıcı memory/talimat/prosedür olarak yazılamaz (onaysız).
10. **Retrieval'da yetki**: RAG sorgusu tenant + kullanıcı ACL filtresiyle; delegated mailbox içeriği ayrı ACL.
11. **MCP**: bölüm 4.4 (pinning, namespace, stdio yasağı).
12. **Test**: fixtures içinde injection korpusu; CI'da "tainted run external action yapamaz" deterministik testleri (modelden bağımsız, policy katmanı testi).

Kalan risk: onay yorgunluğu; kullanıcıya gösterilen metnin kendisi manipüle olabilir (yanlış bilgi); detection/classifier yalnız ek sinyaldir.

## 10. Açık konular / doğrulanmayanlar
- Nango ELv2'nin SaaS iç kullanımına uygulanması ve Enterprise fiyatı — hukuk + satış teyidi.
- Activepieces Embed/Enterprise gerçek fiyatı; `ee` adlı alt klasörlerin (shared/worker) lisans durumu.
- n8n Embed güncel şartları (lisans docs sayfaları 404 döndü).
- Composio/Pipedream/Paragon/Merge/Apideck/Airbyte Embedded güncel fiyat ve on-prem şartları.
- AGPL/GPL yazılımın "yanında, değiştirmeden" on-prem paketinde dağıtılmasının yükümlülükleri (avukat). Öneri: paketimize koyma; müşteri kendi kurar, biz connector veririz.
- Documenso community build'in `ee`'siz çalışması.
- Google/Microsoft mailbox erişim kuralları (diğer araştırma notu).
- Release notları/tarihçesi derinlemesine okunmadı; aktiflik HEAD tarihi ve tag'lerle değerlendirildi.
