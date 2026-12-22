# 06 — Backend / Frontend / Monorepo Stack Araştırması

- Tarih: 2026-12-22. Durum: **Proposed** (hiçbiri PoC ile doğrulanmadı; kurulum veya kod çalıştırma yapılmadı).
- Etiketler: **[VERIFIED]** = bugün birincil kaynaktan okundu. **[UNVERIFIED]** = ikincil kaynak, arama özeti veya kendi çıkarımım. Puanlar ve öneriler benim yargımdır.
- Kapsam dışı: agent framework, AI-UI protokolü, job queue, Supabase/auth, observability, document parser.

## 0. Özet öneri

| Katman | Öneri |
|---|---|
| Runtime | Node.js 26 LTS |
| Dil | TypeScript **6.0.x** (kanonik); 7.x yalnız hızlı `tsc` için opsiyonel |
| Backend | TypeScript modular monolith: **Fastify 5 + Zod 4 + OpenAPI + explicit composition**. NestJS 12 kabul edilebilir ikinci seçenek. .NET reddedilmiyor, bu ürün için önerilmiyor |
| Data | PostgreSQL 18 + **Kysely** + SQL-first migrations + RLS. Alternatif: Drizzle |
| Frontend | **Vite SPA** (static) + TanStack Router veya React Router 8 SPA mode. Next.js yalnız public/marketing site için |
| Monorepo | pnpm + Turborepo + package-per-module + dependency-cruiser |
| Test | Vitest 5 + Playwright |

## 1. Sürüm tablosu

npm satırlarında kaynak `https://registry.npmjs.org/<paket>` (dist-tag `latest`), tarih = yayın tarihi.

| Teknoloji | Güncel stable / LTS | Destek penceresi / not | Kaynak | Durum |
|---|---|---|---|---|
| Node.js 26 "Lithium" | 26.15.1 (2026-12-17), LTS 2026-10-28 | EOL 2029-04-30 | https://nodejs.org/dist/index.json , https://raw.githubusercontent.com/nodejs/Release/main/schedule.json | [VERIFIED] |
| Node.js 24 "Krypton" | 24.24.0 | Maintenance 2026-10-20'den beri, EOL 2028-04-30 | aynı | [VERIFIED] |
| Node.js 27 (sıradaki) | Alpha | Current 2027-04-22, LTS 2027-10-20, EOL 2030-04-30. 27'den itibaren yılda bir major, her major LTS olur | https://github.com/nodejs/Release | [VERIFIED] |
| TypeScript | **7.1.2** (2026-12-17); 6.0.3 son 6.x | Aşağıda "geçişler" | https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/ | [VERIFIED] |
| pnpm | 12.30.1 | 12.0 (2026-08-26) Rust ile yeniden yazım | https://raw.githubusercontent.com/pnpm/pnpm.io/main/blog/releases/12.0.md | [VERIFIED] |
| Turborepo | 2.11.17 | `boundaries` hâlâ experimental | https://registry.npmjs.org/turbo | [VERIFIED] |
| Next.js | 16.5.3 | 16.x Active LTS; 15.x güvenlik yamaları 2027-01-31'e kadar | https://nextjs.org/support-policy | [VERIFIED] |
| React | 19.3.1 | | https://registry.npmjs.org/react | [VERIFIED] |
| NestJS | 12.7.4 (12.0.0: 2026-08-27) | ESM paketler | https://docs.nestjs.com/migration-guide | [VERIFIED] |
| .NET / ASP.NET Core | 11.0.1 (STS), 10.0.16 (LTS) | **Her ikisinin EOL'ü 2028-11-14**; .NET 8 ve 9 2026-11-10'da EOL | https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core | [VERIFIED] |
| Fastify | 5.12.10 (6.0 alpha) | | https://registry.npmjs.org/fastify | [VERIFIED] |
| Hono | 5.0.4 (5.0.0: 2026-12-08, iki haftalık major) | Node >=22.12 | https://registry.npmjs.org/hono | [VERIFIED] |
| tRPC / oRPC / ts-rest | 11.37.2 / 1.17.4 (2.0 beta) / 3.52.1 (2025-03-04) | | https://registry.npmjs.org/@ts-rest/core vb. | [VERIFIED] |
| Tailwind CSS | 4.3.5 | Minimum Chrome 111, Safari 16.4 | https://tailwindcss.com/docs/compatibility | [VERIFIED] |
| shadcn (CLI) | 4.24.1 | Kod kopyalama modeli; 2026-07'den beri default Base UI, Radix destekli, React Aria seçeneği | https://ui.shadcn.com/docs/changelog | [VERIFIED] |
| TanStack Table | 9.3.5 (9.0.0: 2026-08-04) | v8'den API değişiklikleri | https://registry.npmjs.org/@tanstack/react-table | [VERIFIED] |
| TanStack Query | 5.108.9 | | https://registry.npmjs.org/@tanstack/react-query | [VERIFIED] |
| React Hook Form | 7.94.0 (8.0 beta) | | https://registry.npmjs.org/react-hook-form | [VERIFIED] |
| Zod | 4.6.7 | Standard Schema | https://registry.npmjs.org/zod | [VERIFIED] |
| Vite | 8.4.5 | | https://registry.npmjs.org/vite | [VERIFIED] |
| Vitest | 5.1.2 (5.0.0: 2026-09-03) | Node ^22.12 / ^24 / >=26 | https://registry.npmjs.org/vitest | [VERIFIED] |
| Playwright | 1.66.1 | | https://registry.npmjs.org/playwright | [VERIFIED] |
| PostgreSQL | **19.0**; 18.7 | Her major 5 yıl: 19 → 2031-11, 18 → 2030-11. 14 EOL | https://www.postgresql.org/support/versioning/ | [VERIFIED] |
| Expo / React Native | expo 58.1.4 / react-native 0.89.1 | İleri faz. Expo 58'in hangi RN sürümünü pinlediği doğrulanmadı | https://registry.npmjs.org/expo | [VERIFIED] sürüm |
| Docker Compose | v5.8.1 | | https://github.com/docker/compose (git tags) | [VERIFIED] |

PostgreSQL notu: sayfa 19.0 ilk yayınını 2026-11-19 gösteriyor. PG19 yaklaşık bir aylık; ilk sürüm için **PostgreSQL 18** öneririm (yargı). Müşteri altyapısında sunulan sürümü de sınırlar.

### 1.1 Devam eden kırıcı geçişler

1. **TypeScript 7 (native, Go).** 7.0 (2026-07-08) programmatic API olmadan çıktı ve 6.0 default'larını zorunlu kıldı (`strict`, `types: []`, `baseUrl` ve `moduleResolution: node` hata). [VERIFIED] https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/ . 7.1 yeni (ve eskisinden farklı) API getirdi. [VERIFIED] 7.1 yazısı. Ekosistem henüz geçmedi: `typescript-eslint` 8.77 `typescript <6.1.0`; `@nestjs/cli` 12 `~6.0.2`; `@nestjs/swagger` `^5.5 || ^6`. [VERIFIED] npm registry. Sonuç: bugün kanonik sürüm **6.0.x**.
2. **ESM.** NestJS 12, React Router 8, Vitest, Kysely vb. ESM yönünde. NestJS 12 CJS uygulamalar `require(esm)` ile devam edebiliyor. [VERIFIED] https://docs.nestjs.com/migration-guide . Greenfield'de doğrudan ESM.
3. **Decorators.** Node'un native TypeScript desteği stable ama decorator'ları dönüştürmüyor (parse error) ve `tsconfig.json` okumuyor. [VERIFIED] https://nodejs.org/api/typescript.html . NestJS legacy decorator + metadata'ya dayanıyor; esbuild tabanlı araçlar `emitDecoratorMetadata` üretmediği için SWC/tsc zinciri gerekiyor [UNVERIFIED]. `nest build` + TS 7 uyumu doğrulanamadı [UNVERIFIED].
4. **Prisma 8** tam yeniden yazım, hâlâ RC; npm `latest` RC'yi gösteriyor. [VERIFIED] https://www.prisma.io/docs/orm/release-status?view=full
5. **Drizzle 1.0** bir yılı aşkın süredir beta/RC (beta.1 2025-11, rc.6 2026-11-20); stable 0.45.x. [VERIFIED] https://registry.npmjs.org/drizzle-orm
6. **shadcn default primitive** Radix → Base UI (2026-07). **TanStack Table v9**. **React Router 8** (2026-06-17). **TanStack Start 1.0** (2026-10-13). [VERIFIED] registry, https://tanstack.com/blog/tanstack-start-1-0

### 1.2 Supply chain (mimariyi etkileyen)

- 2026-05-11'de 42 `@tanstack/*` paketine (Router/Start reposu) 84 zararlı sürüm yayınlandı; Query, Table, Form, Virtual etkilenmedi. [VERIFIED] https://tanstack.com/blog/npm-supply-chain-compromise-postmortem
- pnpm 11+ `minimumReleaseAge=1440` ve `blockExoticSubdeps=true` default; `allowBuilds` ile build script izni. [VERIFIED] https://raw.githubusercontent.com/pnpm/pnpm.io/main/blog/releases/11.0.md
- Öneri: `minimumReleaseAge` 3-7 güne çıkarılsın, lockfile + frozen install zorunlu, on-prem teslimat hazır image olsun (müşteride `install` yok).

## 2. Backend: NestJS vs ASP.NET Core vs hafif TypeScript stack

### 2.1 AI ekosistemi gerçekleri

- Claude Agent SDK yalnız TypeScript ve Python; diğer dillerden CLI `-p` subprocess olarak sürülebilir. SDK, Claude Code binary'sini çalıştıran bir kütüphanedir; Anthropic Commercial Terms'e tabidir. [VERIFIED] https://code.claude.com/docs/en/agent-sdk/overview
- TS paketi platforma özel binary'leri optional dependency olarak çeker (linux x64/arm64, musl dahil); peer: zod 4, `@anthropic-ai/sdk`, MCP SDK. [VERIFIED] https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/latest . On-prem image'da yeniden dağıtım koşulları **hukuken teyit edilmeli** [UNVERIFIED].
- .NET tarafı boş değil: resmi Anthropic C# SDK (13.24.0), resmi MCP C# SDK (2.5.0), Microsoft Agent Framework (.NET, Anthropic provider, MCP). [VERIFIED] https://github.com/anthropics/anthropic-sdk-csharp , https://github.com/modelcontextprotocol/csharp-sdk , https://learn.microsoft.com/en-us/agent-framework/overview/
- Mimari sonuç: Agent SDK domain uygulamasının içine gömülmemeli; ayrı bir worker/sidecar process arkasında port olmalı. Bu yapılırsa Agent SDK tek başına backend dilini belirlemez.

### 2.2 Matris (1-5, 5 en iyi; puanlar yargı)

| Kriter | NestJS 12 | ASP.NET Core 10/11 | Hafif TS (Fastify + Zod) | Gerekçe |
|---|---|---|---|---|
| Claude Agent SDK / AI / MCP | 5 | 3 | 5 | TS birinci sınıf; .NET'te Agent SDK yok (sidecar gerekir) |
| Geliştirici verimliliği | 4 | 4 | 4 | Nest scaffolding; .NET tooling güçlü; hafif stack'te konvansiyon bir kez bizce yazılır |
| Uçtan uca type safety | 3.5 | 3 | 5 | Tek Zod contract FE+BE; .NET'te OpenAPI codegen; Nest'te DTO class / schema ikiliği riski |
| Sürdürülebilirlik | 3.5 | 5 | 3.5 | .NET LTS disiplini ve geriye uyum; hafif stack disipline bağlı |
| Modülerlik / sınır zorlama | 4 | 5 | 4 | .NET: project reference + `internal` compile-time (https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/internal). TS: package `exports` + lint. Nest: ek olarak DI module `exports` (runtime) |
| Ekip büyütme / hiring | 3.5 | 4.5 | 4 | SO 2026 web framework kullanımı: ASP.NET Core %19,9, NestJS %5,8 (2025: %6,7) [VERIFIED] https://survey.stackoverflow.co/2026/technology/data . Türkiye verisi yok; "TR'de .NET havuzu güçlü" [UNVERIFIED] |
| Runtime performans / bellek | 3 | 5 | 3.5 | Genel kanaat; bugün birincil benchmark okunmadı [UNVERIFIED]. Ürün I/O ve LLM bağımlı, belirleyici değil |
| Deployment footprint | 3.5 | 4.5 | 4 | Image boyutu/RSS ölçülmedi [UNVERIFIED]. Agent worker zaten Node gerektiriyorsa .NET iki runtime demek |
| Test | 4 | 5 | 4 | Vitest; `@nestjs/testing` runner-agnostic; .NET olgun |
| Ekosistem (ORM, queue, OpenAPI) | 4.5 | 4.5 | 4 | Nest hazır modüller; hafif stack'te OpenAPI `@fastify/swagger` 9.10 + `fastify-type-provider-zod` 7.0 (bizim bağlama işimiz) |
| Uzun vadeli enterprise uygunluk | 4 | 5 | 3.5 | Kurumsal algı .NET lehine [UNVERIFIED] |
| AI coding agent uyumu (ek) | 3.5 | 4 | 4.5 | Az sihir, açık bağımlılık grafiği; decorator/DI hataları runtime'da çıkar |

Toplam puan bilerek verilmedi: ağırlıklar ürün sahibine ait.

### 2.3 .NET hakkında dürüst değerlendirme

Güçlü olduğu yerler: sınır zorlama, performans, LTS disiplini, muhasebe/ERP için `decimal`, kurumsal Türkiye satışında algı. Agent katmanı ayrı TS worker olursa .NET core + TS worker geçerli bir mimaridir. Reddetme nedenim: küçük ekipte iki dil, iki toolchain, iki dependency güvenlik süreci; contract paylaşımı codegen'e bağlanır. **Ekip esas olarak C# biliyorsa karar tersine dönmeli.** Not: .NET 10 LTS'in kalan desteği yalnız ~23 ay (2028-11-14), yani erken bir major upgrade planlanmalı.

### 2.4 NestJS proje sağlığı

- Aktif: son commit 2026-12-22, 12.x sık yayın. [VERIFIED] https://github.com/nestjs/nest
- Bus factor: son 12 ayda bot dışı 310 commit'in ~186'sı tek kişiden (kısmi clone sayımı, derinlik 400; yaklaşık) [UNVERIFIED]. Lisans MIT [VERIFIED].
- v12 iyileştirmeleri: ESM paketler, Standard Schema (`@Body({schema})`), Standard Schema'dan OpenAPI, `nest upgrade`. class-validator zorunluluğu kalktı. [VERIFIED] https://docs.nestjs.com/migration-guide
- Ağrı noktaları: legacy decorators (bkz. 1.1); schematics TS 6'ya bağlı; circular dependency/`forwardRef` ve DI hatalarının runtime'da görünmesi (deneyim, [UNVERIFIED]); `nest new` CJS projeleri Jest ile gelir [VERIFIED].

### 2.5 Alternatiflerin sağlığı

Bot dışı commit, son 12 ay, kısmi clone (derinlik 500) — yaklaşık, [UNVERIFIED]; lider payı: Fastify ~%24 (92/381), Hono ~%53, tRPC ~%62, oRPC ~%90 (tek kişi), ts-rest: **yalnız 1 commit**, son stable 2025-03. Repo'lar: https://github.com/fastify/fastify , https://github.com/honojs/hono , https://github.com/trpc/trpc , https://github.com/middleapi/orpc , https://github.com/ts-rest/ts-rest

- **ts-rest: NOT RECOMMENDED** (fiilen durmuş).
- **tRPC:** yalnız kendi frontend'i için iyi; ERP'nin dış entegrasyon API'si OpenAPI ister. Ana contract olarak önermem.
- **oRPC:** OpenAPI + RPC birlikte cazip; tek maintainer ve 2.0 beta. **PROOF OF CONCEPT**.
- **Hono:** 5.0 iki haftalık; edge gereksinimimiz yok. **DEFER**.
- **Fastify 5:** önerilen HTTP katmanı.

### 2.6 Karar önerisi

`packages/modules/<m>` başına `contract` (Zod şemaları, dışa açık), `public` (servis arayüzü) ve private iç kod; uygulama `apps/api` içinde explicit composition root. Gerekçe: modülerlik framework'ten değil package sınırından gelmeli; modülü ayırmak kolaylaşır; decorator borcu yok; AI agent'lar için okunabilir. Riski: konvansiyonu (error model, auth guard, tenant transaction, OpenAPI, event) kendimiz yazıp korumalıyız. Bu disiplin kurulamayacaksa **NestJS 12** seçilsin; o da savunulabilir ve teknik borç sayılmaz. NestJS seçilirse Zod/Standard Schema kullanılsın, domain katmanı Nest'ten import etmesin.

## 3. ORM / query layer (PostgreSQL, multi-tenancy, RLS)

Temel: tenant bağlamı transaction içinde `set_config('app.tenant_id', $1, true)` ile; her tenant sorgusu bu transaction'dan geçmeli. Superuser ve `BYPASSRLS` rolleri RLS'i atlar, table owner için `FORCE ROW LEVEL SECURITY` gerekir [VERIFIED] https://www.postgresql.org/docs/current/ddl-rowsecurity.html . Bu kural kütüphaneden bağımsızdır.

| Araç | Durum | Tx-scoped session var | Migrations / RLS | Dynamic / custom field | Raw SQL | Değerlendirme |
|---|---|---|---|---|---|---|
| **Kysely** 0.29.10 | pre-1.0, Node >=22, aktif; fiilen tek maintainer [UNVERIFIED sayım] | Transaction / controlled transaction içinde `sql` ile (controlled transaction örnekleri mevcut; sayfa içeriği okunmadı, [UNVERIFIED]) https://kysely.dev/docs/category/transactions | Migrator var, policy'ler elle SQL | Güçlü (programatik query builder) | `sql` template | **Öneri** |
| **Drizzle** 0.45.4 | 1.0 RC | Transaction wrapper; resmi RLS dokümanında örnek [VERIFIED] https://orm.drizzle.team/docs/rls | `drizzle-kit`, RLS policy tanımı şemada | `$dynamic`, `sql` | `sql` | İyi alternatif; 1.0 stable olunca yeniden bak |
| **Prisma** 7.10 / 8 RC | 7: 8.0 GA'dan sonra 18 ay yama; 8 RC, uyumluluk garantisi yok [VERIFIED] | 7'de resmi RLS örneği "production için değil" diyor ve her sorguyu batch tx'e sarıyor [VERIFIED] https://github.com/prisma/prisma-client-extensions/tree/main/row-level-security | 8 RLS policy authoring ekliyor [UNVERIFIED] | Dinamik kolon zayıf (yargı) | TypedSQL / raw | **DEFER** |
| **MikroORM** 7.2.16 | stable, aktif; lider maintainer ağırlıklı | Session variable/role'ü runtime'da push ediyor | **Native RLS: policy + migration + filter→RLS köprüsü** [VERIFIED] https://mikro-orm.io/docs/row-level-security | Orta/iyi | var | RLS için en bütünleşik; Unit of Work ve identity map karmaşıklığı. **PoC adayı** |
| **TypeORM** 1.1.4 | 1.0: 2026-05-19 [VERIFIED registry] | QueryRunner ile elle | Migration var, RLS elle | Orta | var | **NOT RECOMMENDED** (yeni projede tip güvenliği diğerlerinin gerisinde; yargı) |

Gerekçe (Kysely): ERP raporlama + metadata-driven custom fields SQL'e yakın katman ister; SQL-first migration RLS, `FORCE RLS`, roller ve JSONB/index'leri tam kontrol eder. Tipler `kysely-codegen` (0.20) ile DB'den üretilebilir. Custom field için önerim: tipli çekirdek kolonlar + `jsonb` extension kolonu + gerektiğinde expression index; EAV'den kaçın.

PoC kabul ölçütleri: (a) tenant context'siz sorgu 0 satır/hata, (b) pool'da context sızıntısı yok, (c) background job yolu da aynı wrapper'dan geçiyor, (d) app rolünde `BYPASSRLS` yok.

## 4. Frontend shell

### 4.1 Next.js bu uygulama için uygun mu?

Uygulama login arkasında; SEO yok; tablo/form/streaming chat ağırlıklı. RSC'nin kazancı küçük, maliyeti belirgin:

- On-prem'de ek Node server process. Self-hosting yapılabilir ama reverse proxy, streaming buffering, çok instance'ta cache handler, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, `deploymentId` yönetimi gerekir; `NEXT_PUBLIC_*` build anında gömülür. [VERIFIED] https://nextjs.org/docs/app/guides/self-hosting
- Güvenlik yüzeyi: RSC'de 2025-12 kritik RCE [VERIFIED] https://react.dev/blog/2025/12/03/critical-security-vulnerability-in-react-server-components ; 2026-10-14 out-of-band yamada iki Critical (CVSS 9.5) açık [UNVERIFIED, ikincil] https://thehackernews.com/2026/10/nextjs-ships-out-of-band-patch-for-two.html . Güncellenmesi zor, air-gapped on-prem kurulumlarda bu ağır bir risktir.
- Backend zaten ayrı API ise server actions ikinci bir iş mantığı kapısı olur.

### 4.2 Karşılaştırma

| Seçenek | On-prem | Data-heavy UI | Server yüzeyi | Olgunluk | Verdict |
|---|---|---|---|---|---|
| Next.js 16 (App Router) | Node server gerekir | RSC az fayda, client component ağırlıklı olur | Yüksek | Çok yüksek, LTS politikası net | Marketing/docs için; app için **önermiyorum** |
| Next.js static export / SPA | Static | Mümkün, framework'ün çoğu atıl | Düşük | Yüksek https://nextjs.org/docs/app/guides/single-page-applications | İkinci tercih |
| **Vite SPA + TanStack Router** (1.171) | Static dosya | Typed search params: filtre/sayfa state'i için iyi (yargı) | Yok | Stable; 2026-05 supply chain olayı | **Öneri** |
| Vite + React Router 8 (framework mode, `ssr:false`) | Static | İyi | Yok | Çok yaygın; hızlı major temposu, Node >=22.22 [VERIFIED registry] | Eşdeğer güvenli alternatif |
| TanStack Start 1.0 | Vite/Nitro ile her yerde | SSR bize gereksiz | Orta | 1.0 iki aylık; yazar RSC'yi kendi sitesinde bıraktı [VERIFIED] https://tanstack.com/blog/tanstack-start-1-0 | **DEFER** |

SPA trade-off: ilk yükleme ve SSR yok (login arkasında kabul edilebilir); code splitting disiplini gerekir; runtime config için image'a gömülü env yerine `/config.json`; authorization tamamen API'de. Streaming AI workspace düz React + SSE/fetch stream ile SPA'da sorunsuz (protokol seçimi başka notta). React Router changelog: https://reactrouter.com/changelog

### 4.3 Dört repo verdict'i

| Repo | Lisans / bakım | Uyum ve sınırlar | Verdict |
|---|---|---|---|
| https://github.com/shadcn-ui/ui | MIT [VERIFIED]; son commit 2026-12-18 | Dependency değil, kod kopyası: güncellemeler bizim işimiz. Default Base UI; RTL dokümanı var (Vite/Next/Start); form dokümanı RHF ve TanStack Form. CLI registry'ye ağ erişimi ister (yalnız geliştirmede) | **ADOPT** (Base UI ile; kendi design-system package'ında) |
| https://github.com/TanStack/table | MIT [VERIFIED]; son commit 2026-12-22 | Headless: a11y, klavye gezinmesi, RTL ve görsel tamamen bizde. Virtualization yerleşik değil, TanStack Virtual (3.15) gerekir [VERIFIED: docs/framework/react/guide/virtualization.md]. v9 yeni; AI agent'lar v8 API'si üretebilir, proje bunun için agent skills dokümanı veriyor [VERIFIED: docs/agent-skills.md]. Excel benzeri inline edit/fill isteniyorsa ayrı data grid değerlendirilmeli. ERP'de default: **server-side** pagination/sort/filter | **ADOPT** |
| https://github.com/react-hook-form/react-hook-form | MIT [VERIFIED]; son commit 2026-12-22 | Zod ile uyumlu. Metadata-driven form motoru değildir: field registry + metadata→Zod üretimini biz yazarız; çok büyük `useFieldArray` formlarında performans PoC gerekir [UNVERIFIED]. 8.0 beta'ya girme | **ADOPT** (7.x) |
| https://github.com/microsoft/playwright | Apache-2.0 [VERIFIED]; son commit 2026-12-21 | E2E + tenant izolasyon senaryoları. Browser indirme için `PLAYWRIGHT_DOWNLOAD_HOST` mirror desteği [VERIFIED: docs/src/browsers.md] | **DEVELOPMENT TOOL ONLY** (üretime girmez; test standardı olarak benimse) |

Tarayıcı notu: Tailwind 4 Chrome 111 / Safari 16.4 ister; on-prem müşterilerde eski tarayıcı sözleşmede belirtilmeli.

### 4.4 i18n (TR + EN)

| Kütüphane | Sürüm | Not |
|---|---|---|
| react-i18next / i18next | 18.0.4 / 27.2.16 | En yaygın, runtime yükleme; on-prem'de sonradan dil/terim override kolay. ICU için eklenti |
| Lingui | 6.13.0 | Derleme zamanı extraction, ICU MessageFormat, küçük runtime |
| Paraglide JS | 3.5.1 | Compiler, tip güvenli mesajlar; runtime override zayıf (yargı) |
| react-intl (FormatJS) | 13.0.0 | ICU standardı |
| next-intl | 4.17.4 | Next'e özgü; SPA seçilirse gereksiz |

Sürümler [VERIFIED] npm registry. Öneri: **i18next + ICU** (tenant bazlı terminoloji override için) veya type-safety öncelikliyse Lingui; küçük PoC. Sayı/tarih/para: `Intl`. Türkçe `toUpperCase/toLocaleUpperCase('tr')` ve DB collation (ICU `tr-TR`) ayrıca test edilmeli. API hata mesajları code döndürsün, metin FE'de çevrilsin. RTL gereksinimi brief'te yoksa yalnız CSS logical properties ile hazır kal.

## 5. Monorepo ve modül sınırları

| Araç | Sürüm | Değerlendirme |
|---|---|---|
| pnpm workspaces + **Turborepo** | 12.30 / 2.11 | **Öneri.** Basit; `turbo boundaries` experimental, güvenme [VERIFIED] https://turborepo.dev/docs/reference/boundaries . Remote cache opsiyonel |
| Nx | 24.1.1 (MIT) | Güçlü generator + boundary lint; daha fazla konsept ve config. 30+ package ve çok ekipte yeniden değerlendir |
| Bun workspaces | 1.5.0 | İkinci runtime/toolchain riski; **DEFER** |
| moon | 2.6.10 (3.0 alpha) | Küçük ekosistem; **DEFER** |

Sürümler [VERIFIED] npm registry. pnpm 12 üç-dört aylık bir Rust rewrite; `packageManager` alanında exact pin, sorun olursa 11.x'e dön (yargı).

Sınırları mekanik zorlama (CI'da zorunlu):
1. **Package-per-module** + `package.json` `exports` ile yalnız public API (deep import çözülemez).
2. pnpm'in strict `node_modules` yapısı: beyan edilmemiş workspace dependency çözülemez.
3. **dependency-cruiser** 18.9 kuralları: modül→modül yalnız `public/contract`, cycle yasak, domain→framework/ORM import yasak. https://github.com/sverweij/dependency-cruiser
4. TS project references (`composite`) [UNVERIFIED fayda].
5. Alternatif/ek: `eslint-plugin-boundaries` 7.4 (editor geri bildirimi). Biome/oxlint tek başına bu kuralları karşılamayabilir [UNVERIFIED].
6. **DB sınırı:** modül başına schema veya tablo öneki + "başka modülün tablosuna sorgu yok" kontrolü (modül başına ayrı Kysely DB tipi). Kod sınırı tek başına ileride ayırmayı mümkün kılmaz.

Her kapı hem pozitif (ihlalde kırmızı) hem negatif (temizde yeşil) test edilmeli.

## 6. İlk sürümde gereksiz / erken / yanlış bulduklarım

| Bileşen | Yargı | Neden |
|---|---|---|
| Next.js (app shell olarak) | Yanlış uyum | Bölüm 4 |
| Next.js + NestJS birlikte iki server | Gereksiz | İki server framework, iki auth/veri yolu |
| Microservices / Kubernetes | Erken | Compose + modular monolith yeter |
| TypeScript 7'yi tek derleyici yapmak | Erken | Tooling `<6.1` |
| Prisma 8 RC, Drizzle 1.0 RC, RHF 8 beta, oRPC 2 beta | Erken | Pre-GA |
| PostgreSQL 19 | Erken | Bir aylık; 18 kullan |
| Expo / React Native | Erken | Önce responsive web; `contract` package'ları hazırlığı sağlar |
| GraphQL | Gereksiz | REST + OpenAPI yeterli (yargı) |
| tRPC'yi tek API yapmak | Yanlış | Dış entegrasyon sözleşmesi yok |
| Nx | Erken | Turborepo yeterli |
| Low-code / metadata-driven her şey | Erken | Önce custom field + tablo/form config; motor yazma |
| TanStack Start / Router dışı SSR | Gereksiz | SEO yok |

## 7. Doğrulanmamış / açık sorular

1. Ekibin ana dili (TS mi C# mi)? Backend kararını en çok bu değiştirir.
2. Türkiye'de .NET vs Node/NestJS işe alım verisi bulunamadı.
3. Performans, bellek, image boyutu ölçülmedi (PoC).
4. `nest build` + TS 7; Kysely/Drizzle/MikroORM RLS davranışı pool altında (PoC).
5. Claude Agent SDK/binary'nin müşteri on-prem image'ında dağıtım koşulları ve air-gapped davranışı (LLM erişimi olmadan AI özellikleri çalışmaz; "air-gapped" kapsamı netleşmeli).
6. 2026-10 Next.js CVE ayrıntıları resmi GHSA'dan okunmadı.
7. React Native sürüm eşlemesi (Expo 58).
