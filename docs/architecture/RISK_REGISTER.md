# Risk Register — AI Business OS

Durum: Proposed — Phase 0, 2026-12-22

**Özet.** Bu kayıt, araştırma notlarından ve [karar matrisinden](DECISION_REVIEW.md) türetilen riskleri toplar. **Olasılık ve Etki nitel yargıdır; ölçüm veya istatistik değildir.** Hiçbir azaltma henüz uygulanmadı. Lisans ve hukuk satırları hukuki görüş değildir.

## Nasıl okunur

- **Sıralama:** önce şiddet bandı (A: Yüksek etki + Yüksek olasılık; B: Yüksek etki + Orta olasılık; C: Orta etki + Yüksek olasılık; D: diğerleri). Band içindeki sıra da yargıdır. ID'ler ilk sıralamayı yansıtır; sonradan ID değiştirilmez, yeni risk sıradaki numarayı alır (R-041 gibi).
- **Kategoriler:** Technical, Security, Privacy, Legal/Licensing, Provider dependency, Operational, Cost, Product scope.
- **Sahip:** roldür, kişi değildir. Ekip 1–3 kişi varsayıldığı için aynı kişi birkaç rol taşır.
- `N01`…`N16` notları `../research/notes/` altındadır; `[UNVERIFIED]` nottaki etikettir. N12 ("mevcut iç sistem" incelemesi): [N12](../research/notes/12-dgs-readonly-review.md).

## A — Kritik (Etki Yüksek, Olasılık Yüksek)

| ID | Kategori | Risk | Kanıt / kaynak | Olasılık | Etki | Azaltma | Erken uyarı sinyali | Sahip (rol) | İlgili karar |
|---|---|---|---|---|---|---|---|---|---|
| R-001 | Product scope | Modül kataloğu ekip kapasitesinin çok üstünde; hiçbir akış satılabilir hale gelmez | D-001; [N08](../research/notes/08-erp-metadata-references.md) | Yüksek | Yüksek | V1 = tek dikey, tek uçtan uca akış; yeni modül müşteri ihtiyacıyla gerekçelendirilir | Aynı anda birden çok modül açık; dikey dilim ertelenir | Product owner | D-001, D-101 |
| R-002 | Product scope | "AI-native" tek başına ayırt edici değil; ERP/CRM ürünleri agent ve MCP sunuyor | [N08](../research/notes/08-erp-metadata-references.md) §10 | Yüksek | Yüksek | Farkı müşteriyle doğrula: önizleme + onay + geri alma, denetlenebilirlik, yerel mevzuat paketi, özel kurulum | Müşteri görüşmesinde "mevcut ürünüm de bunu yapıyor" | Product owner | D-001, D-049 |
| R-003 | Security | Harici içerikle prompt injection: ajan veri sızdırır veya istenmeyen eylem yapar | [N09](../research/notes/09-integration-hub-and-marketing-repos.md) §9; [N05](../research/notes/05-authz-tenancy-supabase.md) | Yüksek | Yüksek | Model dışı politika, sticky taint, onay yükseltme, egress allowlist, argüman bağlama, injection korpusu | Egress red'leri artar; tainted run'da beklenmeyen tool isteği; onaylar saniyeler içinde toplu veriliyor | Security | D-053, D-091 |
| R-004 | Operational | Key-person ve küçük ekip: bilgi tek kişide, güvenlik ve operasyon işleri birikir | Varsayım (D-010 bağlamı); N12 | Yüksek | Yüksek | Sade stack, az bileşen, kısa ADR, runbook, otomatik deploy/rollback, review kapısı | Review bekleyen PR birikir; yalnız bir kişinin yapabildiği iş listesi büyür | Owner | D-002, D-010, D-103 |

## B — Yüksek (Etki Yüksek, Olasılık Orta)

| ID | Kategori | Risk | Kanıt / kaynak | Olasılık | Etki | Azaltma | Erken uyarı sinyali | Sahip (rol) | İlgili karar |
|---|---|---|---|---|---|---|---|---|---|
| R-005 | Security | RLS yanlış yapılandırması (bypass rolü, owner bağlantısı, RLS'siz tablo, session `SET`) veya transaction pooler'da context sızıntısı | [N05](../research/notes/05-authz-tenancy-supabase.md) §2; [N04](../research/notes/04-durable-execution-and-jobs.md) (pooler `[UNVERIFIED]`) | Orta | Yüksek | Ayrı runtime rolü, FORCE RLS, `SET LOCAL`, startup assertion, katalog kapısı, gerçek pooling modunda test, mutation testi (M1 işi) | Katalog allowlist'i büyür; testler yalnız doğrudan bağlantıda koşuyor | Backend | D-061, D-062 (M1) |
| R-006 | Security | Ham SQL veya SQL injection GUC tabanlı RLS'i aşar; AI sorgu yüzeyi tenant sınırını deler | [N05](../research/notes/05-authz-tenancy-supabase.md) §2.4 | Orta | Yüksek | Typed query AST, parametreli derleme, ham SQL tool'u yok, fuzz testi | "Geçici" SQL tool isteği; raporlama için string birleştirme | AI systems + Security | D-046 (M1) |
| R-007 | Privacy | KVKK yurt dışı aktarım dayanağı olmadan LLM/bulut kullanımı; sürekli aktarım açık rızaya dayandırılamaz | [N10](../research/notes/10-platform-api-access-constraints.md) §E; [N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.4; standart sözleşme imzası `[UNVERIFIED]` | Orta | Yüksek | Hukuk danışmanlığı hemen başlar, M3'ten önce tamamlanır; DPA ve alt işleyen listesi; tenant veri politikası | Pilot tarihi yaklaşırken yazılı görüş yok; sağlayıcı sözleşmeyi imzalamıyor | Owner + hukuk | D-090 |
| R-008 | Provider dependency | Veri yerleşimi: birinci taraf Anthropic API'de AB bölgesi yok; Türkiye bölgesi doğrulanmadı. Olası azaltma AB yönlendirmesi (OpenRouter AB uç noktası, Bedrock/Vertex); Agent SDK ile AB uç noktası `[UNVERIFIED]` | [N16](../research/notes/16-agent-sdk-openrouter-reassessment.md) §4; [N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.7 | Orta | Yüksek | Capability kaydında bölge/ZDR; AB yolu PoC-1'de denenir; DPA ve SCC; hesap/faturalama verisinin ABD'de işlenebileceği açıkça yazılır | Müşteri yurt içi veya AB işleme şartı koyar; AB uç noktasında model veya özellik eksik | AI systems | D-042, D-043, D-090 |
| R-009 | Legal/Licensing | Agent SDK'nın SaaS içinde kullanımının Anthropic "offer Claude Code in their products" koşullarına girip girmediği belirsiz; OpenRouter üzerinden kullanım da belirsiz | [N16](../research/notes/16-agent-sdk-openrouter-reassessment.md) §3 (yorum `[UNVERIFIED]`) | Orta | Yüksek | Yazılı teyit sorulur; runtime `AgentRuntime` portu arkasında, ikinci aday her zaman hazır | Yazılı teyit gelmez; koşullar değişir | Owner | D-040, D-044 |
| R-010 | Technical | Agent runtime seçimi (önceden seçilmedi) yanlış çıkar: harici runtime'da oturum başına alt süreç maliyeti, yerel disk state'i ve ölçüm noktasının atlanması; süreç içi döngüde eksik yetenekler | [RUNTIME_BOUNDARIES](../ai/RUNTIME_BOUNDARIES.md) §4; [N16](../research/notes/16-agent-sdk-openrouter-reassessment.md) | Orta | Yüksek | Dört adaylı PoC-1; `AgentRuntime` uyumluluk paketi; bağdaştırıcı değiştirme testi; iki bağdaştırıcı birlikte yaşayabilir | Oturum başına kaynak yüksek; kullanım mutabakatında fark; domain koduna framework tipi sızması | AI systems | D-040 (PoC-1) |
| R-011 | Technical | Ajan run'larında yinelenen yan etki (çift e-posta, çift sipariş) veya "etki oldu, ack kayboldu" | [N04](../research/notes/04-durable-execution-and-jobs.md) §4 | Orta | Yüksek | pg-boss üstünde ince adım günlüğü, idempotency key, fencing, tool sınıflaması, `unknown` durumu, crash testleri | Aynı business reference'tan iki kayıt; `unknown` sayısı artar | Backend | D-054 (PoC-8) |
| R-012 | Security | 2026'da görülen türden supply-chain ele geçirmesi (TanStack Router, LiteLLM, Composio) | D-093; [N02](../research/notes/02-agent-frameworks-and-model-gateway.md); [N06](../research/notes/06-stack-backend-frontend.md); [N09](../research/notes/09-integration-hub-and-marketing-repos.md) | Orta | Yüksek | Pin, bekleme süresi, build script allowlist, SBOM, secret scan, skill/hook inceleme prosedürü | Yeni lifecycle script; advisory; beklenmeyen egress | Platform | D-093, D-100 |
| R-013 | Legal/Licensing | Referans repolardan copyleft bulaşması (Twenty AGPL + Enterprise dosyaları, ERPNext GPL-3, Odoo kapalı paketler) veya kodlama ajanının kodu yeniden üretmesi | [N08](../research/notes/08-erp-metadata-references.md) §1 | Orta | Yüksek | Clean-room; referans repo ürün deposu ve ajan context'i dışında; lisans taraması, review | PR'da referans repoyla aynı adlandırma veya seed verisi | Owner + reviewer | D-094 |
| R-014 | Legal/Licensing | Mevcut iç sistem ile yeni ürün arasında fikrî mülkiyet ayrımı belirsiz (kod, şema, veri, seed, bilgi) | Varsayım: mevcut iç sistem yalnız gereksinim kaynağı; [karar matrisi](DECISION_REVIEW.md) varsayımları; N12 | Orta | Yüksek | Sahiplik yazılı netleştirilsin; kod ve veri taşınmaz; clean-room kuralı | Ajan context'ine eski repo eklenir; eski kayıt örnekleri test verisi olur | Owner + hukuk | D-094 |
| R-015 | Provider dependency | Google Workspace AI addendum (MCP zorunluluğu, 30 gün türetilmiş veri), LinkedIn AI veri yasağı, Slack index ve dağıtım kısıtı ürün tasarımını veya vaadini bozar | [N10](../research/notes/10-platform-api-access-constraints.md) §A–B | Orta | Yüksek | Connector başına veri politikası; MCP istemcisi birinci sınıf; kısıtlı özellik vaat edilmez | Terms güncellemesi; app review reddi | Integrations | D-045, D-082 |
| R-016 | Product scope | Türkiye e-belge uyumu lisanslı özel entegratöre bağlı; anlaşma, fiyat veya API gecikmesi ilk satışı tıkar | [N10](../research/notes/10-platform-api-access-constraints.md) §E | Orta | Yüksek | Entegratör seçimi erken (M3 kapsamı); connector arkasında; ön muhasebe; resmî muhasebe M3'te dışa aktarım dosyası, API M5 sonrası | Ticari görüşme başlamadı; sandbox erişimi yok | Product owner | D-083, D-085 |
| R-017 | Technical | Türkçe belgede çıkarım doğruluğu **ölçülmedi**; sessiz yanlış finans verisi | [N07](../research/notes/07-observability-evals-document-parsing.md) §6; N12 | Orta | Yüksek | Deterministik XML/karekod önce; doğrulama kuralları; inceleme kuyruğu; benchmark | Yüksek insan düzeltme oranı; toplam tutarsızlıkları | AI systems | D-052 (PoC-6) |
| R-018 | Operational | Hetzner'de yönetilen PostgreSQL yok: yedek, PITR, yükseltme ve izleme bizde. Geri yükleme provası disiplini kaybolursa yedek var sanılır; tek tenant restore zor | [N13](../research/notes/13-deployment-hetzner-cloudflare-aws.md) §2; [DEPLOYMENT_PLAN](DEPLOYMENT_PLAN.md) §1 | Orta | Yüksek | Restore provası M3 kapısı ve sonrasında periyodik; istemci tarafı şifreli iki depo (biri Hetzner dışı); yedek yaşı alarmı; RPO/RTO (O-14); veritabanı barındırma kararı (O-18) | Prova tarihi geçti; yedek alarmı susturuldu; tek kişi restore edebiliyor | Platform | D-034, D-061 |
| R-019 | Cost | Tamamlanan görev başına LLM maliyeti ölçülmedi; abonelik marjı negatif olabilir | D-004; [N01](../research/notes/01-claude-agent-sdk-and-terms.md) §6 | Orta | Yüksek | İlk günden kullanım defteri; çağrı öncesi bütçe rezervasyonu; caching; görev başına maliyet metriği | Tenant maliyeti plan fiyatına yaklaşır; retry/döngü kaynaklı token sıçraması | Product owner + AI systems | D-004, D-041 |
| R-020 | Security | Tenant sızıntısı veritabanı dışı bir bileşenden olur (vector, memory, cache, job, export, dosya, trace) | [N05](../research/notes/05-authz-tenancy-supabase.md) §5.4, §6 | Orta | Yüksek | Bileşen bazında izolasyon tablosu, canary, registry'den üretilen iki-tenant testleri | Yeni depo veya cache testsiz eklenir; canary bulgusu | Security | D-061 |
| R-021 | Security | Yetki modeli istisna ve eksen biriktirerek anlaşılmaz olur; fazla yetki veya boş liste hataları | N12 §2; [N08](../research/notes/08-erp-metadata-references.md) §5 | Orta | Yüksek | CASL kendi portumuzun arkasında; ağaç, filtre çevirisi ve explain bizde; katalog senkronu; allow-only başlangıç | Yeni superuser istisnası veya yetki bayrağı; explain'in cevaplayamadığı vaka | Architecture | D-060 |
| R-022 | Security | MCP tool poisoning / rug pull: onaylı server tool tanımını değiştirir veya çıktı üzerinden ajanı yönlendirir | [N09](../research/notes/09-integration-hub-and-marketing-repos.md) §4.4 | Orta | Yüksek | Tenant registry, tanım hash pinning, kendi risk sınıflaması, çıktı untrusted | Tool tanım hash'i değişir; kullanıcıdan server ekleme talebi | Security + Integrations | D-045, D-091 |
| R-041 | Legal/Licensing | Yüksek riskli alan (kişilerin finansı, geçimi, istihdamı, hukuki hakları) action'ı nitelikli insan onayı veya AI beyanı olmadan çalışır; sağlayıcı kullanım politikası ihlali. Kapsama giren action'lar doğrulanmadı | [N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.5; DECISION_REVIEW Ek B `[UNVERIFIED]` | Orta | Yüksek | Platform sınırı: tenant onayı kapatamaz; manifest işareti; şüpheli action kapsamda sayılır; politika metni elle okunur, gerekirse yazılı soru | Kredi limiti veya personel kararı gibi action'da otonomi talebi; işaretsiz yeni action | Product owner + Security | D-053 |
| R-042 | Provider dependency | Çekirdek runtime satıcısının desteklemediği yapılandırmada çalıştırılır (gateway üzerinden Claude dışı model); bir sürüm uyumluluğu bozar | [N16](../research/notes/16-agent-sdk-openrouter-reassessment.md) §2 | Orta | Yüksek | Kademeli model desteği (Tier 1 eval paketi); sürüm pin ve yükseltme öncesi uyumluluk paketi; süreç içi bağdaştırıcı yedek yol | SDK yükseltmesinde araç çağırma veya compaction hatası; model bazlı eval düşüşü | AI systems | D-040, D-042 |
| R-043 | Operational | Agent swarm kalite riski: test kurcalama, sessiz kapsam genişlemesi, çift veya çakışan iş, makul görünen yanlış kod | [N14](../research/notes/14-ci-velocity-and-agent-swarm.md); [DEVELOPMENT_WORKFLOW](../process/DEVELOPMENT_WORKFLOW.md) §5 | Orta | Yüksek | Test kurcalama denetimi, izinli yol listesi, görev sahiplenme, bağımsız inceleme, ajan merge edemez, riskli yollarda insan onayı; çekirdek az ajanla | Silinen/`skip` edilen test; izinli yol dışı diff; aynı hataya iki PR | Owner + reviewer | D-105 |

## C — Orta-yüksek (Etki Orta, Olasılık Yüksek)

| ID | Kategori | Risk | Kanıt / kaynak | Olasılık | Etki | Azaltma | Erken uyarı sinyali | Sahip (rol) | İlgili karar |
|---|---|---|---|---|---|---|---|---|---|
| R-023 | Provider dependency | Platform API onay süreçleri (Meta, Google restricted/CASA, LinkedIn, TikTok, Google Ads) uzun ve takdirî; WhatsApp serbest yanıtları ücretli | [N10](../research/notes/10-platform-api-access-constraints.md) §F2 | Yüksek | Orta | Aşamalı ilk set (M3 ve M5, D-083); başvurular erken; vaat onaya bağlanır | Review reddi; fiyat duyurusu; eksik tüzel kişi/domain belgesi | Integrations | D-083, D-084 |
| R-024 | Operational | Süreç yükü: kural, karar defteri ve onay kartları büyür, teslim yavaşlar | N12 §6 | Yüksek | Orta | Kısa ADR, otomatik changelog, kısa kural dosyası; kural yerine CI kapısı; hedefli CI ve tren | Doküman PR'ları kod PR'larını geçer; koordinatör darboğazı | Owner | D-103, D-104 |
| R-025 | Technical | Çok yeni sürümler ve kırıcı geçişler: pgvector 1.0, PostgreSQL 19, TypeScript 7, MCP spec yeniden tasarımı, MCP SDK v1 bakım sonu (Ocak 2027; Agent SDK hâlâ v1 ister), Claude modellerinde yıllık ID döngüsü | [N03](../research/notes/03-memory-and-retrieval.md); [N06](../research/notes/06-stack-backend-frontend.md); [N09](../research/notes/09-integration-hub-and-marketing-repos.md) §4 | Yüksek | Orta | PostgreSQL 18, TS 6.0.x, MCP SDK v2 (v1 yalnız izole worker'da), pin + upgrade testi; model adı konfigürasyon | Araç zinciri uyumsuzluğu; deprecation bildirimi | Platform | D-020, D-028, D-045 |
| R-026 | Cost | On-prem sürüm kayması ve destek maliyeti; her ek servis her kurulumda çoğalır | D-002; [N05](../research/notes/05-authz-tenancy-supabase.md) §5.3 | Yüksek | Orta | Aynı image ve şema; zorunlu depo PostgreSQL + S3; destek penceresi (güncel ve bir önceki); upgrade CI testi | Pencere dışı kurulum; müşteriye özel hotfix isteği | Platform + Owner | D-002, D-003 |
| R-044 | Privacy | Cloudflare Free/Pro TLS'i sonlandırır ve istek/yanıtı açık görür (alt işleyen); bölgesel işleme yalnız Enterprise | [N13](../research/notes/13-deployment-hetzner-cloudflare-aws.md) §3 | Yüksek | Orta | Alt işleyen listesi ve DPA; aydınlatma metninde yer alır; gerekiyorsa plan yükseltme veya Cloudflare'siz kurulum | Müşteri sözleşmesinde yurt içi veya AB işleme şartı | Owner + hukuk | D-034, D-090 |
| R-045 | Technical | Benimsenen AI kütüphanelerinde hızlı major sürüm değişimi (AI SDK yılda yaklaşık 2 major, MCP SDK v2); yükseltme kırar veya callback hatası sessiz yutulur | [N15](../research/notes/15-build-vs-adopt.md) (d) | Yüksek | Orta | Exact pin; portlar; major yükseltme ayrı PR ve uyumluluk paketi; kontrol noktası ToolExecutor içinde; hata enjeksiyonu testi | Güvenlik yaması yalnız yeni major'da; yükseltme PR'ı bekliyor | AI systems | D-041, D-106 |

## D — İzlenecek (diğer riskler)

| ID | Kategori | Risk | Kanıt / kaynak | Olasılık | Etki | Azaltma | Erken uyarı sinyali | Sahip (rol) | İlgili karar |
|---|---|---|---|---|---|---|---|---|---|
| R-027 | Technical | Inner-platform effect: metadata, override katmanları, kendi migration motoru, DB'de kod | [N08](../research/notes/08-erp-metadata-references.md) §9(e) | Orta | Orta | Code-first çekirdek; pack yalnız veri; builder'lar ertelenir; "3+ tenant istiyor mu" kapısı | "Bu alan neden böyle davranıyor" sorusu; pack'e kod isteği | Architecture | D-012, D-070, D-074 |
| R-028 | Technical | Custom field depolama performansı (JSONB istatistiği, yan tablo kayması, büyük tenant'ta sıralama) | [N08](../research/notes/08-erp-metadata-references.md) §9(b) | Orta | Orta | JSONB + tipli yan tablo; alan limiti; reconcile işi; yük PoC'si | Plan sapması; p95 artışı; yan tablo farkı | Backend | D-071 (PoC-5) |
| R-029 | Legal/Licensing | Dar risk: yalnız model kullanımını müşteriye kalem kalem, sağlayıcı birimine yakın yansıtan bir fiyat modeli OpenRouter §7 (API erişiminin yeniden satışı) kapsamında sayılabilir. AI özelliklerini ürüne gömme §5.1 ile öngörülür | [N16](../research/notes/16-agent-sdk-openrouter-reassessment.md) §4 | Düşük | Orta | Fiyat paket veya görev bazında; ham erişim, anahtar ve kredi satılmaz; kalem bazlı model seçilirse yazılı soru | Fiyatlandırmada token/kredi kalemi talebi | Owner | D-043 |
| R-030 | Cost | BYOK hata verince sessiz fallback ile platform kredisine fatura (OpenRouter, Vercel AI Gateway) | [N02](../research/notes/02-agent-frameworks-and-model-gateway.md) B.1–B.2 | Orta | Orta | Fallback yasak; "never use shared capacity"; kullanım defteri ve sağlayıcı mutabakatı | BYOK tenant'ında platform harcaması | AI systems | D-041, D-043 |
| R-031 | Privacy | ZDR dışı özellikler ve 30 gün saklama isteyen modeller, tenant'a verilen saklama vaadini bozar; saklama metinleri arasında gerilim var | [N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.7, §6 | Orta | Orta | Capability kaydında ZDR/retention bayrağı; politika uymayan model seçilemez; sözleşmeyle netleştirme | Yeni model veya Batch/Files kullanımı review'suz eklenir | AI systems + Security | D-042, D-090 |
| R-032 | Privacy | Silme talebi türetilmiş verilerde (embedding, memory, cache, trace, yedek) eksik kalır | [N03](../research/notes/03-memory-and-retrieval.md) §1.7, §2.5 | Orta | Orta | Kendi fact şeması + provenance cascade; purge doğrulama taraması; yedek politikası sözleşmede | Registry'ye eklenmemiş yeni veri deposu | Backend + Security | D-050, D-082 |
| R-033 | Privacy | Log, trace ve geliştirme observability araçlarına gerçek veri veya secret sızar | [N07](../research/notes/07-observability-evals-document-parsing.md) §2; [N02](../research/notes/02-agent-frameworks-and-model-gateway.md) A.3 | Orta | Orta | İçerik log/trace/audit'e kopyalanmaz (D-065); kaynakta redaction; Langfuse yalnız sentetik veriyle; telemetry varsayılanlarını kapat; canary taraması | Debug için içerik loglama isteği | Security | D-032, D-065 |
| R-034 | Legal/Licensing | Pakete konan servisler copyleft/source-available yükümlülüğü doğurur (MinIO AGPL, ClamAV GPL, ELv2/SSPL/BSL bileşenler) | [N04](../research/notes/04-durable-execution-and-jobs.md); [N05](../research/notes/05-authz-tenancy-supabase.md) §3.3; [N07](../research/notes/07-observability-evals-document-parsing.md) §5 | Orta | Orta | Kurulum paketinin lisans envanteri; SBOM kapısı; hukuk görüşü | Yeni container incelemesiz eklenir | Platform | D-027, D-031, D-080, D-093 |
| R-035 | Provider dependency | Tek bakımcılı kritik bağımlılıklar (pg-boss, CASL, openid-client; ayrıca Kysely) bakımsız kalır | [N15](../research/notes/15-build-vs-adopt.md) (d); [N04](../research/notes/04-durable-execution-and-jobs.md) §1 | Orta | Orta | Kendi portlarımız; pin; kritik yollar için sözleşme testi; izin verici lisansla fork planı | Release durur; issue yanıtsız | Platform | D-030, D-060, D-106 |
| R-036 | Technical | Modül sınırları niyette kalır, monolith iç içe geçer | D-010; [N06](../research/notes/06-stack-backend-frontend.md) §5 | Orta | Orta | Package `exports` + dependency-cruiser CI kapısı (pozitif/negatif testli) | Kural istisnası; modüller arası tablo sorgusu | Architecture | D-010 |
| R-037 | Security | Onay yorgunluğu veya tersine her şeyin onaya gitmesiyle AI'ın kullanılmaz olması | D-053; [N09](../research/notes/09-integration-hub-and-marketing-repos.md) §9; N12 | Orta | Orta | Risk kademeli politika; geri alınabilir otomasyon; onay metriği | Onay süresi çok kısa veya kuyruk yaşlanıyor | Product + Security | D-053 |
| R-038 | Technical | Türkçe retrieval ve metin işleme (İ/ı, collation, FTS) kalitesi kanıtsız | [N03](../research/notes/03-memory-and-retrieval.md) §6; D-014 | Orta | Orta | TR/EN golden set; ICU collation testleri | Arama "bulamadı" şikâyeti | AI systems | D-014, D-050 (PoC-7) |
| R-039 | Provider dependency | Sağlayıcı ve SDK soyutlaması sızar (caching, citations, thinking); "provider-agnostic" vaadi en düşük ortak paydaya iner; AI SDK sık major | [N02](../research/notes/02-agent-frameworks-and-model-gateway.md) A.3 | Orta | Orta | Claude-first + sözleşmeyle taşınabilirlik; adapter sınırı; contract test; AI SDK veya doğrudan SDK seçimi PoC-1 ile | Domain kodunda provider tipi | AI systems | D-042 |
| R-040 | Security | Credential deposunun veya anahtarın ele geçirilmesi ya da anahtar kaybı: bağlı hesaplar ve BYOK anahtarları tehlikede veya kullanılamaz | [N09](../research/notes/09-integration-hub-and-marketing-repos.md) §2.4, §7; D-092 | Düşük | Yüksek | Bakımı süren envelope encryption kütüphanesi sarmalanır; tenant başına sarılı veri anahtarı; fail-closed; ayrı anahtar yedeği; rotation ve revoke tatbikatı | Olağandışı token kullanımı; çözme hataları | Security + Platform | D-092 |
| R-046 | Technical | AI akış yanıtları Cloudflare Tunnel arkasında arabelleğe alınır veya 125 sn okuma zaman aşımıyla kesilir `[UNVERIFIED]` | [N13](../research/notes/13-deployment-hetzner-cloudflare-aws.md) §3 | Orta | Orta | SSE içerik türü ve 15–30 sn heartbeat; uzun işler iş + akış; M1'de gerçek zone üzerinde deneme; istemci kaldığı yerden sürer | 524 hataları; akışın toplu gelmesi | Platform | D-034 |
| R-047 | Technical | Affected-only CI, beyan edilmemiş çalışma zamanı bağımlılığı olan hatayı PR'da kaçırır | [DEVELOPMENT_WORKFLOW](../process/DEVELOPMENT_WORKFLOW.md) §2; [N14](../research/notes/14-ci-velocity-and-agent-swarm.md) | Orta | Orta | Güvenlik paketleri her PR'da tam; merge sonrası tam paket; gecelik önbelleksiz; gölge dönem; kaçak ölçümü; bilinmeyen dosya = tam paket | Merge sonrası kırılan test PR'ın etkilenen kümesinde değil | Platform | D-104 |
| R-048 | Security | Merge queue aracı özel depoda üçüncü tarafa yazma yetkisi ister; araç veya hesabı ele geçirilirse kod değişebilir | [N14](../research/notes/14-ci-velocity-and-agent-swarm.md) §B | Düşük | Yüksek | Önce bir günlük deneme ve izin incelemesi; asgari izin; aksi halde Enterprise Cloud veya kendi küçük betiğimiz (O-17); korumalı `main` | Uygulama izin genişletme isteği; beklenmeyen commit | Owner + Security | D-104 |
| R-049 | Provider dependency | Benimsenen kütüphanelerde tek tedarikçi yoğunlaşması (AI SDK ve Better Auth aynı şirkete ait): lisans veya yön değişikliği | [N15](../research/notes/15-build-vs-adopt.md) (d) | Düşük | Orta | Portlar; izin verici lisanslı sürümde kalabilme; CI lisans değişimi alarmı | Lisans veya fiyat duyurusu; özellik ücretli pakete taşınır | Owner | D-026, D-106 |
| R-050 | Provider dependency | OpenRouter paylaşılan hesabı bir müşterinin ihlali yüzünden askıya alınır; müşteri ihlalinden biz sorumluyuz (§5.2, §5.5) | [N16](../research/notes/16-agent-sdk-openrouter-reassessment.md) §4 | Düşük | Yüksek | Tenant başına workspace ve anahtar; model koşulları kullanıcı sözleşmesinde; kötüye kullanım izleme; doğrudan sağlayıcı yedek yolu | Sağlayıcı uyarısı; tek tenant'ta anormal trafik | Owner + Security | D-043 |

## Kategori görünümü

| Kategori | Riskler |
|---|---|
| Technical | R-010, R-011, R-017, R-025, R-027, R-028, R-036, R-038, R-045, R-046, R-047 |
| Security | R-003, R-005, R-006, R-012, R-020, R-021, R-022, R-037, R-040, R-048 |
| Privacy | R-007, R-031, R-032, R-033, R-044 |
| Legal/Licensing | R-009, R-013, R-014, R-029, R-034, R-041 |
| Provider dependency | R-008, R-015, R-023, R-035, R-039, R-042, R-049, R-050 |
| Operational | R-004, R-018, R-024, R-043 |
| Cost | R-019, R-026, R-030 |
| Product scope | R-001, R-002, R-016 |

```mermaid
flowchart LR
    S["Kapsam ve ekip kapasitesi"] --> O["Operasyon ve süreç yükü"]
    C["Harici içerik ve connector"] --> I["Prompt injection, MCP poisoning"]
    T["Multi-tenant paylaşımlı şema"] --> L["Tenant sızıntısı"]
    P["LLM sağlayıcı bağımlılığı"] --> K["KVKK, yerleşim, koşullar, maliyet"]
```

## İzleme kuralları (öneri)

- Her milestone kapısında A ve B bandı gözden geçirilir; erken uyarı sinyali görülen risk o hafta ele alınır.
- Yeni bağımlılık, sağlayıcı, connector veya kurulum bileşeni eklemek bu register'a bakmayı gerektirir.
- Kapanan risk silinmez; "Kapalı" notu ve kanıtı eklenir.

## İlk 10 risk ve onu kapatacak (azaltacak) PoC veya karar

Sıralama tabloyla uyumlu bir yargı seçimidir. "Kapatır" tam yok etmek anlamına gelmez.

| # | Risk | Kapatan / azaltan PoC, iş veya karar | Kabul kanıtı |
|---|---|---|---|
| 1 | R-001 Kapsam | D-001 + D-101 owner kararı (O-02) | Tek dikey ve tek akış yazılı; kapsam dışı listesi |
| 2 | R-003 Prompt injection | D-053 + D-091; M1 `ProposedAction` işi, M2 taint ve injection korpusu | Tainted run onaysız dış eylem yapamaz (deterministik test) |
| 3 | R-002 Ayırt edicilik | Müşteri doğrulaması (karar; PoC değil) | Hedef müşterilerden farkı teyit eden görüşmeler |
| 4 | R-004 Ekip kapasitesi | Ekip ve dil kararı (O-07), D-103 hafif yönetişim | İsimli yedek sorumlular; otomatik deploy/rollback |
| 5 | R-005 RLS / pooler | M1 tenant izolasyonu işi | İki tenant, gerçek pooling modu, mutation testi kırmızı |
| 6 | R-006 Ham SQL | M1 modül sözleşmesi ve veri keşfi işi | Forged AST ile tenant ve scope aşılamaz |
| 7 | R-007 + R-008 KVKK ve yerleşim | D-090, O-03 + hukuk görüşü; AB yolu PoC-1'de | Yazılı aktarım dayanağı; AB uç noktası denemesi |
| 8 | R-009 + R-010 + R-042 Runtime, koşullar ve destek | PoC-1 (dört aday) + Anthropic yazılı teyidi (O-01) | Yazılı cevap; oturum başına kaynak, uyumluluk ve mutabakat ölçümü |
| 9 | R-018 Yedek ve geri yükleme | M3 restore provası (O-14) | Boş sunucuya PITR; süre kaydedilmiş |
| 10 | R-011 Çift yan etki | PoC-8 (M3 kapısı) | Crash testlerinde idempotent tool etkisi tam bir kez |

R-017 (doğruluk) PoC-6 ile, R-019 (maliyet) PoC-9 ve kullanım defteriyle izlenir.

## Açık çelişkiler

Yalnız hâlâ açık olan noktalar; ayrıntı [SECURITY_ARCHITECTURE](../security/SECURITY_ARCHITECTURE.md) sonundadır.

1. Anthropic'in iki saklama beyanı (R-031).
2. Agent SDK kullanım koşulları için yazılı teyit (R-009).
3. Doğrulanmamış: `SET LOCAL`/pooler, Tunnel arkasında SSE, Agent SDK ile AB uç noktası (R-005, R-046, R-008).
4. Yüksek riskli alan kapsamı (R-041).
5. Tenant anahtar imhası ile yedekteki anahtar kopyaları (R-032, R-040).
6. İki kişilik break-glass onayı tek kişilik ekipte uygulanamaz (R-004).
