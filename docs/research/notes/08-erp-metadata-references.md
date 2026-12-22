# 08 — ERP / Metadata-Driven Platform Referans İncelemesi

- Tarih: 2026-12-22
- Kapsam: Odoo, Frappe + ERPNext, Twenty (+ Medusa, Payload, NocoBase). Yalnız mimari referans; kod yazılmadı, hiçbir şey kurulmadı/çalıştırılmadı.
- Etiketler: **[VERIFIED]** = bugün kaynak koddan/resmi sayfadan okundu. **[UNVERIFIED]** = arama özeti, üçüncü taraf ya da genel mühendislik bilgisi. **[ÖNERİ]** = bu notun yazarının değerlendirmesi (kanıt değil, karar değil).
- Lisans yorumları hukuki görüş değildir.

## 0. İncelenen sürümler

| Kısaltma | Repo | Commit (HEAD, 2026-12-22) |
|---|---|---|
| `odoo@` | github.com/odoo/odoo (default branch `20.0`) | `0794a693b7c075515916c10e077c72c741cc660f` |
| `frappe@` | github.com/frappe/frappe (`develop`, `17.0.0-dev`) | `a2280ba1110bb6dc567f33b0968cacbc727be540` |
| `erpnext@` | github.com/frappe/erpnext (`develop`) | `2df3769966c4054a3747ab3d6b8600168fc21565` |
| `twenty@` | github.com/twentyhq/twenty (`main`) | `3af46acb122cf07b13e53b18e65a0f6eb29a3af1` |
| `industry@` | github.com/odoo/industry | `050536b3e467233cfc6c1e434f21187a5634641a` |
| `medusa@` | github.com/medusajs/medusa | `37539d7e38f90c40335996f51c4094e2bd596152` |
| `nocobase@` | github.com/nocobase/nocobase (`main` = v3) | `ae95a115a420a32bdf01a1fc689778a02766e141` |
| `payload@` | github.com/payloadcms/payload | `c3bb921197a77055b2870b1f63206c935adb3893` |

Okuma sparse checkout ile yapıldı; "repo'da X yok" ifadeleri incelenen dizinlerle sınırlıdır.

## 1. Lisanslar ve kirlenme (contamination) riski

| Repo | Lisans [VERIFIED] | Kaynak |
|---|---|---|
| Odoo Community | LGPL-3 (modül manifestlerinde de `LGPL-3`) | `odoo@:LICENSE`, `addons/*/__manifest__.py`; https://www.odoo.com/documentation/master/legal/licenses.html |
| Odoo Enterprise | Odoo Enterprise Edition License: abonelik şartı; publish/distribute/sublicense/sell yasak | aynı resmi sayfa |
| odoo/industry | Kök `LICENSE` LGPL-3 görünüyor, fakat **117 manifestin 117'si `OEEL-1`** (proprietary) | `industry@:LICENSE`, `*/__manifest__.py` |
| Frappe | MIT | `frappe@:LICENSE` |
| ERPNext | GPL-3 | `erpnext@:license.txt`, `erpnext/hooks.py` (`app_license`) |
| Twenty çekirdek | AGPL-3 + "Twenty Application Exception" (§7) | `twenty@:LICENSE` |
| Twenty Enterprise dosyaları | `/* @license Enterprise */` başlıklı dosyalar ticari lisanslı; üretimde abonelik şart | `twenty@:LICENSE` |
| Twenty SDK / shared / ui / apps | MIT (paket bazında) | `twenty@:LICENSE` |

Twenty'de dikkat [VERIFIED]:
- İncelenen dizinlerde **885** dosya Enterprise işaretli. Bunlar arasında `engine/metadata-modules/validation-rule/`, `row-level-permission-predicate/`, `engine/permissions/internal/` ve hatta `permissions/record-permissions-read.service.ts` ile `record-field-permissions-read.service.ts` var (AI tool provider bunları import ediyor). Yani "yalnız AGPL kısmını al" pratikte temiz ayrılmıyor.
- MIT ilan edilen `twenty-shared` içinde de 5 Enterprise işaretli dosya var (`src/types/RowLevelPermission*.ts`). Paket lisansına değil **dosya başlığına** bakılmalı.
- Application Exception yalnız Twenty platformu **üzerinde** uygulama geliştirmeyi serbest bırakır; Twenty'nin kendisini değiştirip sunarsanız AGPL (§13 network clause) tam uygulanır.

### Kapalı kaynak ürün için sonuç [ÖNERİ]

| Eylem | Odoo (LGPL) | Frappe (MIT) | ERPNext (GPL) | Twenty (AGPL) | Enterprise / OEEL |
|---|---|---|---|---|---|
| Fikir öğrenmek için okumak | Olur (clean-room) | Olur | Olur (clean-room) | Olur (clean-room) | Okumayın |
| Kod kopyalamak / TS'e "port" etmek | Yapmayın (türev eser riski) | Olur, telif notu korunarak | Yapmayın | Yapmayın | Yasak |
| Ürüne gömmek / dağıtmak | Modifiye edilmemiş kütüphane olarak şartlı; on-prem'de relink/kaynak yükümlülüğü | Olur | Ürünü GPL'e çekme riski (on-prem dağıtım) | SaaS'ta bile kaynak açma yükümlülüğü | Ticari sözleşme |
| Ayrı servis olarak API ile konuşmak | Genelde olur | Olur | Genelde olur | Genelde olur | Lisans gerekir |

**Clean-room pratiği [ÖNERİ]:** (1) referans kodu okuyan kişi/agent davranış ve kavram notu yazar, kod/identifier/test/seed verisi/UI metni kopyalamaz; (2) implementasyonu yapan yalnız bu notu ve kendi tasarım dokümanını görür; (3) referans repo'lar ürün repo'sunun ve coding-agent context'inin dışında tutulur; (4) CI'da license scan + benzerlik kontrolü; (5) `@license Enterprise` ve `OEEL` dosyaları hiç açılmaz; (6) şema/alan adları (ör. hesap planı, demo data, industry pack içeriği) taşınmaz. LLM'lerin eğitim verisinden bu kodu yeniden üretme riski için de code review'da uyanık olunmalı.

Not: bu araştırmada `industry@` altında manifestler ve tek bir XML (`appointment_break_management/data/uninstall_hook.xml`) okundu; buradan hiçbir içerik taşınmamalı.

## 2. Modül / app sistemi

### Odoo
- Manifest: `__manifest__.py` sözlüğü. Varsayılan anahtarlar: `depends`, `data`, `demo`, `version`, `license`, `category`, `auto_install`, `application`, `external_dependencies`, `pre_init_hook`, `post_init_hook`, `uninstall_hook`, `assets`, `countries` [VERIFIED — `odoo@:odoo/modules/module.py` `_DEFAULT_MANIFEST`].
- Lifecycle: install/upgrade/uninstall UI'dan "immediate" ya da sonraki restart'ta; upgrade'de modül içi migration script'leri `pre`/`post`/`end` aşamalarında [VERIFIED — `odoo/modules/migration.py` `MigrationManager`, `addons/base/models/ir_module.py`].
- Dependency: uninstall tüm downstream bağımlıları da `to remove` yapar [VERIFIED — `ir_module.py` `button_uninstall`, `downstream_dependencies`].
- Kayıt sahipliği: modülün yarattığı her kayıt `ir.model.data` (XML ID) ile izlenir. `noupdate` kayıtlar upgrade'de ezilmez; `noupdate` olmayan ve yeni sürümün data dosyasında bulunmayan kayıtlar **silinir** [VERIFIED — `ir_model.py` `_process_end`, `odoo/tools/convert.py`].
- **Uninstall yıkıcıdır:** XML ID'lerin gösterdiği kayıtlar silinir, modülün alan/tabloları `ALTER TABLE … DROP COLUMN … CASCADE` / `DROP TABLE` ile düşürülür [VERIFIED — `ir_model.py` `_module_data_uninstall`, `_drop_column`]. "Disable" diye ara durum yok.

### Frappe / ERPNext
- App = Python paketi + `hooks.py` (`required_apps`, `doc_events`, `permission_query_conditions`, `fixtures`, `domains`, `scheduler` …); Module = app içi gruplama; DocType = JSON tanım + controller sınıfı [VERIFIED — `erpnext@:erpnext/hooks.py`, `frappe@:frappe/core/doctype/*`].
- Schema güncelleme: `migrate` sırasında patch'ler (pre/post model sync) → `sync_all()` → fixtures → customizations [VERIFIED — `frappe/migrate.py`].
- Uninstall (`remove_app`): bağımlı app varsa reddeder, default backup alır, `dry_run` destekler, sonra app'in DocType tablolarını `DROP TABLE` eder [VERIFIED — `frappe/installer.py` `remove_app`, `_delete_doctypes`]. `dry_run` + otomatik backup iyi fikir; tablo düşürmek kötü varsayılan.

### Twenty
- İki katman: (1) workspace metadata (`objectMetadata`, `fieldMetadata`, view, role, workflow…) ve (2) **app manifest**: `objects`, `fields`, `indexes`, `logicFunctions`, `frontComponents`, `roles`, `skills`, `agents`, `mcpServers`, `views`, `navigationMenuItems`, `pageLayouts`, `validationRules`, `workflows` … [VERIFIED — `twenty@:packages/twenty-shared/src/application/manifestType.ts`].
- Entity'ler `universalIdentifier` ile ortamlar arası stabil kimlik taşır [VERIFIED — `twenty-shared/src/application/`].
- Apply = manifest → mevcut durumla diff → workspace migration; **`dryRun`** ile plan hesaplanabilir; `inferDeletionFromMissingEntities=true` default'u manifestten çıkan entity'yi silme sayar [VERIFIED — `engine/core-modules/application/application-manifest/application-manifest-migration.service.ts`].
- Field silme: DB kolonu `CASCADE` ile düşer [VERIFIED — `workspace-migration-runner/action-handlers/field/services/delete-field-action-handler.service.ts`]. Ayrıca `isActive` ile deactivate kavramı var [VERIFIED — `field-metadata.entity.ts`].

## 3. Metadata-driven entity modeli ve custom fields

### Fiziksel saklama [VERIFIED]

| Sistem | Tanım | Değer |
|---|---|---|
| Odoo custom field (`ir.model.fields`, `state='manual'`, DB CHECK ile `x_` prefix) | DB satırı | **Gerçek kolon** (DDL), registry yeniden kurulur — `ir_model.py` (`init_models(..., update_custom_fields=True)`, `_drop_column`) |
| Odoo **Properties** field | Tanım parent kayıtta (ör. picking type, product) veya `properties.base.definition` | **JSONB** — `odoo/orm/fields_properties.py`; JSONB operatörleriyle aranabilir |
| Odoo company-dependent / translate field | kod | JSONB (`{company_id: value}`) — `odoo/orm/fields.py` |
| Frappe `Custom Field` | DB satırı; meta'ya runtime'da eklenir | **Gerçek kolon** (`frappe.db.updatedb`) — `custom/doctype/custom_field/custom_field.py`, `model/meta.py` `add_custom_fields` |
| Frappe `Property Setter` | standart alan/DocType property override satırı | şema dışı overlay — `meta.py` `apply_property_setters` |
| Twenty | `fieldMetadata` (shared `core` şeması) | **Gerçek kolon**, workspace'e özel Postgres şemasında `workspace_<base36>` — `workspace-datasource/utils/get-workspace-schema-name.util.ts`, `twenty-orm/workspace-schema-manager/` |

İncelenen üç sistemin hiçbiri kullanıcı alanları için birincil model olarak **EAV** kullanmıyor.

### DDL yaklaşımının gözlenen bedelleri [VERIFIED]
- **Odoo:** field silme, view'larda kullanım kontrolü, bağımlı field zinciri, registry reload (`ir_model.py` `_prepare_update`).
- **Frappe:** tanımı silinen alanın kolonu kalır ("ghost column"); ayrıca `trim-tables` / `trim-database` bakım komutları gerekiyor (`model/meta.py` `trim_table`, `commands/site.py`). Veri kaybını önler ama şema birikir. Type değişikliği için `USING` cast mantığı ve whitelist (`ALLOWED_FIELDTYPE_CHANGE`) — `database/postgres/schema.py`, `customize_form.py`. MariaDB'de row-size limiti ayrıca yönetiliyor (`database/mariadb/database.py` `MAX_ROW_SIZE_LIMIT = 65_535`).
- **Twenty:** drop edilen kolonlar Postgres "column slot" tüketmeye devam ediyor; tablo başına 1200 slot kullanılınca **tabloyu yeniden kuran** bir mekanizma yazılmış (lock timeout 8s, max 10M satır, FK/index yeniden kurma) — `workspace-schema-manager/services/workspace-schema-table-rebuild-manager.service.ts`, `constants/*`, `workspace-migration-runner/constants/object-rebuild-minimum-used-column-slot-count.constant.ts`. (Postgres 1600 kolon limiti: https://www.postgresql.org/docs/current/limits.html [UNVERIFIED bugün açılmadı].) Index'ler `CREATE INDEX CONCURRENTLY` ile transaction dışında (`workspace-schema-index-manager.service.ts`).

### Export / import (ortamlar arası)
- **Odoo:** data dosyaları (XML/CSV) + XML ID; `base_import_module` ile zip halinde **data module** import edilir (admin only, yalnız `.xml/.csv/.sql` yüklenir, eksik dependency otomatik kurulur, Studio customization için `web_studio` şartı) [VERIFIED — `addons/base_import_module/models/ir_module.py`]. Data dosyaları server action Python kodu taşıyabilir (safe_eval) — "data" ≠ "güvenli". `web_studio` Community repo'da yok (Enterprise) [VERIFIED — `odoo@:addons/`].
- **Frappe:** iki yol: `fixtures` (hooks'ta filtreli doctype listesi → JSON → migrate'te **üzerine yazar**) ve `export_customizations` (Custom Field + Property Setter + opsiyonel permission → modülün `custom/<doctype>.json`; `sync_on_migrate`; developer_mode şartı) [VERIFIED — `utils/fixtures.py`, `modules/utils.py`]. Açık bir versiyon/diff/rollback yok (incelenen dosyalarda).
- **Twenty:** app manifest + `universalIdentifier` + diff/dry-run (bkz. §2). Workspace'te UI ile yapılmış değişiklikler için `overrides` JSONB katmanı var [VERIFIED — `field-metadata.entity.ts`].

### Binlerce tenant'lı PostgreSQL tasarımı için trade-off [ÖNERİ]

| Strateji | Artı | Eksi |
|---|---|---|
| Schema/DB per tenant + gerçek kolon | native tip, index, constraint, basit raporlama | migration tenant sayısıyla çarpılır; catalog bloat; connection/search_path yönetimi; kısmi başarısız upgrade; DDL lock |
| Shared schema + JSONB | tek migration; custom field = satır; RLS ile doğal | planner istatistiği zayıf; FK/unique yok; index stratejisi ayrıca gerekir |
| EAV | sınırsız esnek | join patlaması, raporlama kâbusu |
| Önceden ayrılmış typed slot kolonları | index'lenebilir | sayı limiti, anlamsız kolon adları |

## 4. Multi-tenancy modelleri

- **Odoo:** database-per-tenant; `--db-filter` host'a göre DB seçer; her DB için process belleğinde ayrı `Registry` (LRU) [VERIFIED — `odoo/http/router.py` `db_filter`, `odoo/orm/registry.py`]. Aynı DB içinde multi-company = record rule ile ayrım. Sonuç [ÖNERİ]: güçlü izolasyon ve tenant başına modül seti; RAM ve upgrade maliyeti tenant sayısıyla artar.
- **Frappe:** site = ayrı database + DB user; app'ler site başına kurulur [VERIFIED — `frappe/installer.py` `_new_site`]. Upgrade site site `migrate`.
- **Twenty:** tek database; metadata shared `core`, veri workspace başına schema. Upgrade komutları workspace'leri tek tek dolaşır (`--dry-run` var), instance komutları fast/slow ayrılmış, `database/commands/upgrade-version-command/1-21 … 2-75`; rolling deploy için entity'lerde `@WasIntroducedInUpgrade/@WasRemovedInUpgrade` dekoratörleri [VERIFIED — `database/commands/command-runners/workspace.command-runner.ts`, `field-metadata.entity.ts`]. Bu, schema-per-tenant'ın gerçek işletme yükünün en somut kanıtı.
- Frappe ve ERPNext'te Postgres kod yolu var; ERPNext'in Postgres'i resmi production desteği olarak sunup sunmadığı **[UNVERIFIED]**.

## 5. Permission modeli

### Odoo 20 — büyük değişiklik [VERIFIED]
`ir.model.access` (ACL) ve `ir.rule` (record rule) tek modele birleşmiş: **`ir.access`** = (model, opsiyonel group, operation `crud` alt kümesi, opsiyonel domain). Group'lu kayıt = **permission** (aralarında OR), group'suz kayıt = **restriction** (hepsi sağlanmalı). Modüller `security/ir.access.csv` gönderir (`odoo@:odoo/addons/base/models/ir_access.py`). Ek olarak field düzeyinde `groups=`; `sudo()` bypass yaygın mekanizma.
→ 20 yıllık iki-mekanizmalı modelin sadeleştirilmesi: bizim de **tek** grant/restriction modeliyle başlamamız için güçlü sinyal [ÖNERİ].

### Frappe [VERIFIED — `frappe/permissions.py`, `core/doctype/docperm/docperm.json`, `database/query.py`]
Katmanlar: Role Permission (DocType × role: read/write/create/delete/submit/cancel/amend/share…), `permlevel` (alan grupları), `if_owner`, **User Permissions** (link değerine göre kayıt kısıtı), **DocShare**, `permission_query_conditions` hook'u, Server Script permission query, controller `has_permission`. Ayrıca "Permission Inspector" ve `has_permission` debug log'u var — katman sayısının teşhis aracı gerektirdiğinin itirafı.

### Twenty
- `Role` + `objectPermission` (read/create/update/softDelete/destroy boolean'ları) + `fieldPermission` [VERIFIED — `metadata-modules/object-permission/`].
- Row-level predicate ve validation rule dosyaları **Enterprise** lisanslı [VERIFIED].

### Basit admin UI + güçlü enforcement [ÖNERİ]
Al: modül bazlı hazır rol preset'leri; object × action matrisi; az sayıda adlandırılmış **record scope** (own / team / branch / company / all); hassas alan grubu; "bu kullanıcı bunu neden görüyor/göremiyor" açıklayıcısı; enforcement tek query chokepoint + Postgres RLS (tenant izolasyonu için).
Tuzaklar: kullanıcıya serbest domain/SQL ifadesi yazdırmak; permlevel sayıları; "restrict" ile "grant" semantiğinin karışması; sharing'in rol modelini delmesi; bypass API'leri (`sudo`, `ignore_permissions` — ERPNext GL yazımında `ignore_permissions=1`, `general_ledger.py` `make_entry`).

## 6. Business logic: finans/stok invariant'ları, hook, workflow, rapor

### Frappe/ERPNext document lifecycle [VERIFIED]
- `docstatus` 0 Draft → 1 Submitted → 2 Cancelled; geçişler merkezi kontrol; submit sonrası yalnız `allow_on_submit` alanları değişir (`model/document.py` `check_docstatus_transition`, `validate_update_after_submit`). Düzeltme = cancel + amend. Bu fikir sade ve güçlü.
- Ancak ledger **varsayılan olarak tam immutable değil:** cancel, orijinal GL satırlarında `is_cancelled=1` UPDATE edip ters kayıt ekler; yalnız `enable_immutable_ledger` açıkken orijinale dokunulmaz ve ters kayıt iptal günü tarihine atılır (`erpnext/accounts/general_ledger.py` `make_reverse_gl_entries`). `Repost Accounting Ledger` gibi yeniden yazma araçları var (`accounts/doctype/`).
- Stock ledger: `is_cancelled` işaretleme + geriye tarihli kayıtlarda gelecekteki SLE'leri güncelleyen repost (`stock/stock_ledger.py` `set_as_cancel`, `update_qty_in_future_sle`, `repost_future_sle`).
- Debit = credit uygulama katmanında, tolerans + round-off satırı ile (`process_debit_credit_difference`).

### Odoo [VERIFIED — `addons/account/models/account_move.py`]
- Posted move'da belirli alanlar yazılamaz; fiscal/tax lock date; sequence gap koruması.
- **Opsiyonel** hash zinciri (`inalterable_hash`): varsa düzenleme ve draft'a döndürme yasak. **Opsiyonel** `restrictive_audit_trail`: post edilmiş kayıt silinemez. Ters kayıt `_reverse_moves`. Hash'siz ve kilitsiz durumda `button_draft` ile geri açılabilir.
- Enforcement Python `write/unlink` override'larında; `skip_readonly_check`, `force_delete` context bayraklarıyla atlanabiliyor.

**Ders [ÖNERİ]:** immutability sonradan "setting" olarak eklenirse iki davranış sonsuza kadar yaşar. Gün 1'den: ledger append-only (DB trigger / UPDATE-DELETE grant yok), yalnız reversal; balanced-entry DB transaction'da; period lock; idempotency key; context-flag ile bypass yok; on-hand/bakiye = ledger'dan türetilen yeniden hesaplanabilir projection.

### Event / workflow / automation / rapor
- Odoo: ORM method override (inheritance) + `base.automation` tetikleyicileri (on_create, on_write, on_stage_set, on_time…) + server actions (DB'de saklanan Python, `safe_eval`) [VERIFIED — `addons/base_automation/`, `ir_actions.py`].
- Frappe: `doc_events` hook'ları (`*` dahil), Server Script (config'te `server_script_enabled` kapısı), Workflow (state/transition, `allow_self_approval`), yeni `automation_engine` paketi (events/queue/registry) [VERIFIED — `model/document.py`, `utils/safe_exec.py`, `model/workflow.py`, `automation_engine/`].
- Twenty: workflow builder (code, HTTP, AI agent, form, delay, if/else, iterator, filter action'ları) [VERIFIED — `modules/workflow/workflow-executor/workflow-actions/`]; logic function'lar app olarak.
- Rapor: Frappe'de Report DocType (query report / script report) [VERIFIED — `core/doctype/report`]; Twenty'de view/group-by + dashboard [VERIFIED kısmi — `database-tool.provider.ts`]. Odoo pivot/graph view'ları bu turda incelenmedi [UNVERIFIED].

## 7. API ve AI/agent yüzeyi

### Odoo
- `POST /json/2/<model>/<method>` bearer API key; `/doc` ile model başına dinamik API dokümanı (`addons/api_doc`); XML-RPC/JSON-RPC deprecated [VERIFIED — `addons/rpc/controllers/json2.py`, `__init__.py`, `addons/api_doc/controllers/api_doc.py`].
- Community repo'da `ai*`/`mcp*` addon yok [VERIFIED]. AI agent + MCP, Odoo 20 release notes'ta (§10).

### Frappe — built-in MCP server [VERIFIED]
- `POST /api/v2/mcp`, OAuth2 veya API token; `System Settings > Enable MCP` (yeni site'larda açık); ek rol listesi.
- **13 generic tool:** search_doctypes, get_doctype_schema, search_methods, get_method_schema, list_document_methods, list/get/count/create/update/delete_document, call_method, call_document_method. Method tool'ları yalnız System User'a. Read/write mevcut permission kontrollerinden geçer; GET-whitelisted method rollback'li çalışır; submit/cancel `call_document_method` ile.
- MCP tarafında **onay/confirmation adımı yok**; "skills" kataloğu var.
- Kaynak: `frappe@:frappe/mcp/{server.py,access.py,tools/}`, `frappe/api/v2.py`; https://docs.frappe.io/framework/guides-integration/mcp.md

### Twenty [VERIFIED]
- Metadata'dan otomatik REST + GraphQL (`engine/api/{rest,graphql}`), MCP server (`engine/api/mcp/`).
- Object başına CRUD tool üretimi, `{operation}_{object}` adlandırma; **progressive disclosure**: `get_tool_catalog` → `learn_tools` (schema) → `execute_tool`; `load_skill`. Role permission'ları tool provider'da uygulanıyor (`core-modules/tool-provider/providers/database-tool.provider.ts`, `tools/*.ts`, `api/mcp/tools/get-tool-catalog.tool.ts`). App manifest kendi `skills/agents/mcpServers` ekleyebiliyor.

### "AI capability contract" için çıkarım [ÖNERİ]
Generic CRUD (Frappe/Twenty) keşif için iyi, **ERP yazma işlemleri için yetersiz**: invariant'ı olan işlemler domain command olmalı (`invoice.post`, `stock.transfer.confirm`), ledger entity'lerinde generic create/update/delete **hiç üretilmemeli**. Her action beyanı: stable id+version; açıklama; input/output schema (tenant custom field'ları runtime'da eklenir); required permission; risk class (`read` / `draft` / `commit` / `irreversible` / `external`); preconditions; `preview()` (dry-run, etkilenecek kayıtlar); idempotency key; compensating action; approval policy; audit. Keşif üç adımlı (search → describe → execute). Tenant'ın yazdığı label/description metinleri modele **data** olarak gider (prompt injection yüzeyi). Agent, kullanıcının yetkisini asla aşmaz.

## 8. Ek referanslar (en fazla üç)

| Proje | Lisans [VERIFIED] | Ödünç alınacak tek fikir |
|---|---|---|
| **Medusa** | MIT; RBAC, OIDC SSO, audit modülleri **Enterprise** (`ENTERPRISE-LICENSE.md`) | İzole modüller + **`defineLink`**: modüller arası ilişki FK/import yerine deklaratif link ile (`packages/core/utils/src/modules-sdk/define-link.ts`; `deleteCascade`, `readOnly`, pivot tablo). TS modular monolith için en doğrudan referans. |
| **Payload** | MIT (`LICENSE.md`) | **Code-first typed collection config → DB şeması + API + admin UI**, sürümlü `up/down` migration (`docs/database/migrations.mdx`, `packages/payload/src/database/migrations/`). Core domain'ler için model. |
| **NocoBase** | "NocoBase License" (Apache-2.0 + ek şartlar; ek şartlar üstün): no-code/low-code/**AI platform SaaS/PaaS** sunmak yasak, marka kaldırma kısıtlı (`LICENSE.txt`, 24 Şub 2026) | **Uyarı sinyali:** `main` artık `nocobase-v3`: "people define needs, agents write code"; plugin = kod (`defineServerPlugin`: serviceProviders, routes, migrations — `packages/examples/app-plugin-lifecycle-example/server/plugin.ts`); eski hat `2.0` branch'inde. Metadata-ağırlıklı bir no-code platform code-first'e dönmüş. Dönüşün gerekçesi [UNVERIFIED]. **Kod alınmamalı.** |

**Directus** dışarıda bırakıldı: lisans artık **Monospace Sustainable Core License (MSCL-1.0-GPL)**, "Competing Use" yasağı ve license key kısıtı var [VERIFIED — https://raw.githubusercontent.com/directus/directus/main/license].

## 9. Sentez — tamamı [ÖNERİ], durum: Proposed

### (a) Code-first core ↔ metadata extension ayrımı

| Code-first (typed schema, migration, test) | Metadata (tenant config) |
|---|---|
| Tenant, identity, permission engine | Custom field, label, help text |
| Ledger, journal, tax, money/currency, numbering, period lock | View, saved filter, column set, form layout |
| Stock ledger, valuation, reservation | Pipeline/stage, tag, category, reason code |
| Document lifecycle (draft→posted→reversed) | Approval workflow, automation (yalnız modülün yayınladığı trigger/action kataloğundan) |
| Core entity'ler (party, product, order, invoice…) | Print/e-mail template, dashboard |
| Domain actions + invariant'lar | Role preset, sınırlı basit validation |
| AI action tanımları | Industry pack |

Kurallar: metadata core invariant'ı gevşetemez; tenant kodu / raw SQL / eval yok; "custom object" MVP'de yok, sonra gerekirse yalnız ledger'sız basit entity olarak; bir custom field birçok tenant'ta tekrarlanıyorsa core'a terfi ettirilir.

### (b) Custom field storage
**Öneri:** shared schema + `tenant_id` + RLS; her genişletilebilir tabloda `custom jsonb`; tanımlar `field_definition` tablosunda.
- JSON key = **immutable field id** (ad değil); rename bedava.
- Yazarken tanımdan üretilen validator (tip, required, options) tek chokepoint'te; decimal/money string olarak, tarih ISO.
- Filtre/sıralama/unique gereken ("indexed") alanlar için: typed sidecar `custom_field_index(tenant_id, entity, field_id, record_id, v_text, v_num, v_date, v_bool)` aynı transaction'da; unique = partial unique index. Basit eşitlik için GIN yeterli olabilir. **Tenant başına runtime DDL / expression index yok** (binlerce tenant'ta index patlaması).
- İlişki (reference) alanları JSON'da değil, FK'li link tablosunda.
- Tip değiştirme yok: yeni alan + önizlemeli backfill. Silme yok: `archived`; fiziksel purge ayrı, onaylı iş.
- Raporlama: tanımdan üretilen typed view / analytics replica'da flatten.
- Tenant başına limit (ör. entity başına 100 alan, 20 indexed).

**Failure modes:** JSONB için zayıf planner istatistiği (yanlış plan); büyük JSON'da TOAST + tam değer rewrite; sidecar drift (reconcile job + test); DB seviyesinde tip/FK garantisi yok → ikinci yazım yolu (import, SQL fix) veri bozar; unindexed sort büyük tenant'ta yavaş; "noisy neighbor". **PoC gerekli:** 1k tenant, 10M satır, filtre+sort p95; JSONB+sidecar vs schema-per-tenant. Alternatif (schema-per-tenant DDL) seçilirse Twenty'nin migration runner / rebuild / upgrade-aware ORM düzeyinde altyapı maliyeti kabul edilmiş olur.

### (c) Module manifest ve Industry pack

**Module manifest (kod, TypeScript, build'de tip/CI kontrollü):**
`id, version (semver), platformRange, dependsOn[] (hard), integratesWith[] (optional, link ile), entities[] (extensible flag, izinli custom field tipleri, data classification), links[], queries[], actions[] (§7 sözleşmesi), events[] (versioned payload), permissions[], rolePresets[], settingsSchema, uiContributions, automationTriggers/Actions, migrations (forward-only), lifecycle { onEnable, onDisable, exportTenantData }`.
CI kuralı: modül başka modülün tablosuna/iç koduna erişemez.

**Industry pack (yalnız data, kod yok, JSON/YAML + JSON Schema):**
- İçerik: `id, version, platform/module version range, dependsOnPacks[] (acyclic; conflictsWith)`, custom field'lar, view/form, stage/category, workflow, template, role preset, dashboard, AI instruction/skill metni, opsiyonel demo data (ayrı bayrak). Her obje stable `universalId` + `ownerPack`.
- **Validation:** schema, referans bütünlüğü, modül dependency, limitler, permission genişletme ve side-effect'li automation taraması, imza/checksum.
- **Preview/dry-run:** create/update/archive/conflict listesi; etkilenen kayıt sayısı; yeni yetkiler; aktifleşecek automation'lar.
- **Apply:** tek plan, idempotent, **apply journal** (önceki değerler), onay + audit.
- **Upgrade:** three-way merge (son uygulanan pack ↔ tenant'ın mevcut hali ↔ yeni sürüm). Tenant değişikliği kazanır; conflict kullanıcıya sorulur.
- **Rollback:** journal'dan **config** geri alınır; veri geri alma vaadi verilmez; veri yazılmış alan silinmez, arşivlenir.

**Pack değiştirmek ASLA:** kolon/veri/kayıt silmez; alanı retype etmez; tenant'ın düzenlediğini sessizce ezmez; post edilmiş belgeye, ledger'a, kullanılan hesap/numaratöre dokunmaz; atanmış rolü kaldırmaz ya da sessizce yetki genişletmez; dış etkili automation'ı onaysız açmaz; "kaldırılan pack"in alanlarını yok etmez.

Kötü emsaller [VERIFIED]: Frappe `Domain` deaktive edilince ilgili **Custom Field tanımlarını siliyor** ve rolleri `Has Role`'den kaldırıyor (`core/doctype/domain/domain.py` `remove_custom_field`, `domain_settings.py`). Odoo `industry` paketleri data module olmalarına rağmen `web_studio`'ya bağımlı olabiliyor (51/117) ve uninstall davranışını `base.automation` içine yazılmış Python ile "hook" taklidi yapıyor (`appointment_break_management/data/uninstall_hook.xml`) — pack formatı yetersiz kalınca koda kaçılıyor.

### (d) Enable / disable semantiği
Ayrı kavramlar: **deployed** (kod tüm SaaS'ta) → **entitled** (lisans) → **enabled** (tenant) → **purged**.
- Enable: dependency planı göster, onayla; idempotent seed.
- Disable: menü/API/AI tool kapanır, automation ve event consumer'lar durur, **veri ve custom field'lar aynen kalır**; izinli kullanıcı export alabilir; yeniden enable eski hale döner. Enabled bağımlısı varsa reddet. Açık iş (ör. bekleyen stok hareketi) varsa uyar/engelle. Disable sırasında üretilen event'ler için politika (atla ve "catch-up" action sun) açıkça tanımlanmalı.
- Purge: ayrı, nadir, export + retention süresi + çift onay; yasal saklamaya tabi finans verisi purge edilmez.
- DB migration'ları tüm tenant'lar için modül durumundan bağımsız koşar.

### (e) Inner-platform effect uyarıları (bu kod tabanlarından)
1. **Alan tipi sistemi büyür:** metadata alanı kısa sürede formula, morph relation, unique, index, permission, override ister (Twenty `field-metadata.entity.ts`).
2. **Kendi migration motorunuzu yazarsınız** (Twenty workspace-migration builder/runner, tablo rebuild; Frappe schema sync + trim; Odoo registry reload).
3. **Override üstüne override:** Property Setter, `overrides` JSONB, view inheritance, `noupdate` — "bu alan neden böyle davranıyor?" sorusu cevapsızlaşır. Tek, görünür overlay katmanı olsun.
4. **DB'de kod:** server action / server script / Studio → test edilemeyen, upgrade'de kırılan, güvenlik yüzeyi.
5. **İş kuralı "setting" olur:** immutable ledger opsiyonu → iki muhasebe davranışı.
6. **Permission katmanı birikir** (Frappe); Odoo iki mekanizmayı ancak 20'de birleştirdi.
7. **Bypass bayrakları** (`ignore_permissions`, `sudo`, `force_delete`, `ignore_validate`) invariant'ı isteğe bağlı yapar.
8. **Generic her şey** (CRUD API/MCP) domain invariant'larını arka kapıdan tehdit eder.
9. **Uninstall = DROP** (Odoo, Frappe; Twenty'de field delete) müşteri verisi kaybı.
10. Kural: metadata özelliği eklemeden önce "3+ tenant istiyor mu, kodla modül olarak verilemez mi?" kapısı.

## 10. Rekabet gerçeklik kontrolü (AI agents in ERP/CRM)

| Ürün | Bugün sunulan | Durum |
|---|---|---|
| Odoo 20 | agent'ların kayıt create/update etmesi, automated/scheduled action'dan tetikleme, dosya soru-cevap, "skills", voice, MCP ile bağlanma, tool-call limitinde onay; AI için IAP credit şart | [VERIFIED — https://www.odoo.com/odoo-20-release-notes ]; Community'de yok (repo'da modül yok [VERIFIED]; "Enterprise only" ifadesi partner blog [UNVERIFIED]) |
| Frappe / ERPNext | built-in MCP (v16+); v16.60 (18 Kas 2026) "Flow" AI harness **alpha**, BYOK, kullanıcının yetkisine uyar; Studio'da agent ile app üretimi | [VERIFIED — https://frappe.io/blog/product-updates/announcing-framework-erpnext-and-frappe-hr-v1660 , docs] |
| Twenty | MCP server, workflow içi agent'lar, AI chat + skills, AI ile view/dashboard kurma, Classify step | [VERIFIED — https://twenty.com/releases (listelenen son 2.52.0, 27 Eki 2026), repo] |
| SAP | Joule Work "customer rollout başlıyor", Joule Assistants/Agents, Joule Studio, A2A; basın açıklaması açık bir GA beyanı içermiyor (6 Eki 2026) | [VERIFIED — https://news.sap.com/2026/10/sap-connect-sap-puts-autonomous-enterprise-to-work/ ] |
| Microsoft D365 F&O | ERP MCP server: data + **form** + action tool'ları, rol bazlı dinamik context, tool-call başına ücret; static server 1 Eki 2026'da emekli | [VERIFIED — https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/copilot/copilot-mcp (güncelleme 2026-09-01)] |
| Salesforce | Hosted MCP Servers GA (29 Nis 2026), Agentforce, "Headless 360" | [UNVERIFIED — yalnız arama özeti: https://developer.salesforce.com/blogs/2026/04/salesforce-hosted-mcp-servers-are-now-generally-available ] |

**Sonuç [ÖNERİ]:** "ERP'de MCP / agent kayıt oluşturuyor" artık **farklılaştırıcı değil**, table stakes. Olası farklar: typed domain action + preview + onay + reversal garantisi; agent'ın yaptığı her şeyin denetlenebilir/geri alınabilir olması; agent'ın **configuration** (pack/workflow) önerip dry-run ile uygulatması; on-prem + model seçimi; yerel mevzuat paketleri. Her biri müşteriyle doğrulanmalı.

## 11. Repo kararları

| Repo | Karar | Gerekçe |
|---|---|---|
| odoo/odoo | **ARCHITECTURAL REFERENCE** | Modül graph'ı, XML ID, `ir.access`, lock date/hash. LGPL + Python; gömülmez. Enterprise/OEEL içerik okunmaz. |
| frappe/frappe | **ARCHITECTURAL REFERENCE** | MIT (seçici kopyalama hukuken mümkün) ama Python/kendi framework'ü; docstatus, Customize Form overlay, export/dry-run, MCP tasarımı. |
| frappe/erpnext | **ARCHITECTURAL REFERENCE** | GPL-3; domain davranışı (ledger, stock repost) ve anti-pattern kaynağı. Kod alınmaz. |
| twentyhq/twenty | **ARCHITECTURAL REFERENCE** | Stack olarak en yakını (TS, Postgres, metadata, MCP) fakat AGPL + Enterprise karışık; fork/embed **NOT RECOMMENDED**. MIT SDK/manifest tipleri fikir için; bağımlılık yapılmaz. |

## 12. Doğrulanamayanlar / açık sorular
- Ticari lisans/AGPL-LGPL yorumları için hukukçu görüşü.
- JSONB+sidecar vs schema-per-tenant performansı — PoC yapılmadı.
- Odoo major version upgrade'in Community'de pratik yolu (OpenUpgrade, upgrade.odoo.com) — incelenmedi.
- Odoo pivot/rapor motoru, Twenty export/import UX'i, Frappe `automation_engine` olgunluğu — derin okunmadı.
- Salesforce ve SAP GA ayrıntıları; Odoo AI'ın sürüm/plan kapsamı.
- NocoBase v3'e dönüş gerekçesi ve 2.x geçiş planı.
- Açık karar adayları: (1) custom field storage, (2) tenant izolasyon modeli, (3) custom object MVP'de var mı, (4) ledger immutability'nin DB seviyesinde zorlanması.
