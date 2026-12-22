# 10 — Platform API erişim kısıtları (üçüncü taraf, multi-tenant uygulama)

Araştırma tarihi: **2026-12-22**. Kod yazılmadı, hesap açılmadı. Açık kaynak entegrasyon/workflow araçları kapsam dışı.

**Etiketler**
- **[VERIFIED]** = ilgili resmi sayfa bugün açılıp okundu. Sayfalar bir fetch aracının özetiyle okundu; sözleşme/tebliğ metinlerine dayanan kararlardan önce birincil metin insan tarafından okunmalı.
- **[UNVERIFIED]** = yalnız arama özeti, ikincil kaynak, sayfa açılamadı ya da çıkarım.
- KVKK/vergi/ödeme bölümleri **hukuki görüş değildir**.
- Süre yazılmayan yerde platform süre yayımlamıyor demektir; tahmin eklenmedi.

---

## A. E-posta, takvim, doküman, mesajlaşma

| Platform | Konu | Bulgu | Durum / Kaynak |
|---|---|---|---|
| Gmail | Scope sınıfları | `gmail.send` **sensitive**; `gmail.readonly`, `.modify`, `.compose`, `.insert`, `.metadata`, `.settings.*`, `mail.google.com` **restricted** | [VERIFIED] https://developers.google.com/workspace/gmail/api/auth/scopes |
| Google OAuth | Restricted verification + CASA | Restricted veri sunucuda saklanıyor/iletiliyorsa CASA zorunlu; **her 12 ayda** yeniden. Doğrulama "several weeks". Self-hosted/sunucu saklama muafiyet değil. Demo video, domain, privacy policy gerekir | [VERIFIED] https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification |
| CASA | Maliyet | Ücret değerlendirici laboratuvara ödenir; piyasa aralığı yaklaşık 500–4.500 USD/yıl olarak aktarılıyor; resmi fiyat listesi okunmadı | [UNVERIFIED] https://deepstrike.io/blog/google-casa-security-assessment-2025 |
| Google OAuth | Muafiyetler | Internal (aynı Workspace org), <100 kullanıcı, test modu, admin'in "trusted" yaptığı uygulama için verification gerekmez | [VERIFIED] https://support.google.com/cloud/answer/13464323 |
| Google OAuth | Token ömrü | Testing statüsünde refresh token 7 günde düşer; Gmail scope'lu token parola değişince düşer; hesap+client başına 100 refresh token | [VERIFIED] https://developers.google.com/identity/protocols/oauth2 |
| Workspace | Domain-wide delegation | Super admin, service account client ID + scope'ları Admin console'da yetkilendirir; merkezi şirket posta kutusu için alternatif. Restricted scope verification kuralı DWD ile ortadan kalkmaz (brand verification gerekmez) | [VERIFIED] https://developers.google.com/identity/protocols/oauth2/service-account ; https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification |
| Google genel | Limited Use | Veri yalnız kullanıcıya görünen özellik için; reklam/kredi skoru/satış yasak; türetilmiş veri de kapsamda; insan erişimi kısıtlı | [VERIFIED] https://developers.google.com/terms/api-services-user-data-policy |
| Workspace | AI politikası | Kullanıcıya özel model dışında eğitim yasak; üçüncü taraf AI'a aktarım yalnız görünür özellik + kullanıcı rızası; agent eylemlerinde granüler onay beklenir; prompt injection koruması; kalıcı kopya kısıtı | [VERIFIED] https://developers.google.com/workspace/workspace-api-user-data-developer-policy |
| **Workspace** | **AI Tools Addendum (yeni)** | AI Agent olan / AI Agent tarafından sürülen araç **Google MCP kullanmak zorunda**; AI indexing/embedding/query için sistematik veri çeken araçlar da kapsamda. "Google Technical Information" (embedding, memory index, user profile, org graph vb.; tanım "user data içermez" der) **en fazla 30 gün**; bağlantı kesilince user data ve GTI silinir; eğitim/fine-tune/eval/distillation yasak; Google servisine benzer ürün geliştirmek için kullanım yasak. Son değişiklik 2026-12-21 (bir gün önce) | [VERIFIED] https://workspace.google.com/terms/ai-tools/ |
| Workspace | Uygulama tarihi | MCP zorunluluğu **2027-02-01**'den itibaren; dış agent REST çağırırsa Standard tier kotasında kalır; OAuth client'ta "AI agent" (is_agentic) işaretlenir, klasik özellikler ayrı client'ta tutulur | [VERIFIED] https://developers.google.com/workspace/guides/quota-usage-tiers ; https://workspaceupdates.googleblog.com/2026/11/mcp-servers-cli-standardized-usage-tiers-now-available.html |
| Workspace | Internal-use exception | Yalnız aynı Workspace org, internal OAuth/service account, üçüncü tarafla API erişimi paylaşılmaz, super admin açar | [VERIFIED] https://developers.google.com/workspace/guides/quota-usage-tiers |
| Gmail MCP | Araçlar | `/mcp/v1` 30 araç, `send_message`, `reply`, `forward` dahil; `/mcp/v1self` gönderim içermez. Gmail restricted scope'ları yine istenir | [VERIFIED] https://developers.google.com/workspace/gmail/api/reference/mcp ; https://developers.google.com/workspace/guides/configure-mcp-servers |
| Workspace | Fiyatlandırma (yeni) | **2027-04-01**'den itibaren Gmail/Calendar/Drive Scaled Tier faturalanır: 1K istek başına Light 0,10 / Medium 0,20 / Plus 0,25 / Premium 0,50 USD; REST'te günlük ücretsiz kota var, MCP'de yok. MCP Standard Tier 5.000 istek/gün/proje/ürün | [VERIFIED] https://developers.google.com/workspace/guides/quota-pricing ; https://developers.google.com/workspace/drive/api/guides/limits |
| Gmail | Rate limit | 1.200.000 quota unit/dk/proje; 6.000/dk/kullanıcı | [VERIFIED] https://developers.google.com/workspace/gmail/api/reference/quota |
| Drive | Scope | `drive.file` non-sensitive (önerilen); `drive`, `drive.readonly`, `drive.metadata*`, `drive.activity*` restricted | [VERIFIED] https://developers.google.com/workspace/drive/api/guides/api-specific-auth |
| Calendar | Scope sınıfı | Hangi Calendar scope'unun sensitive olduğu resmi sayfada sınıflandırılmamış; Console'da kontrol edilmeli | [UNVERIFIED] https://developers.google.com/workspace/calendar/api/auth |
| Microsoft | Publisher verification | Ücretsiz; doğrulanmış Microsoft AI Cloud Partner Program hesabı + publisher domain. Risk-based step-up açıkken doğrulanmamış multitenant uygulamaya kullanıcı rızası engellenir | [VERIFIED] https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview |
| Microsoft | Consent | Admin, kullanıcı rızasını kapatabilir/"verified publisher + low impact" ile sınırlayabilir; admin consent gerektiren izinler ayrıca admin ister. Pratikte her kurumsal müşteride admin onboarding adımı planlanmalı | [VERIFIED] (ilk cümle) https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-user-consent |
| Exchange | App-only mailbox kısıtlama | **RBAC for Applications**, Application Access Policies'in yerini aldı. Entra'daki scope'suz izin ayrıca kaldırılmazsa kısıt etkisiz (izinler birleşir). Cache 30 dk–2 saat | [VERIFIED] https://learn.microsoft.com/en-us/exchange/permissions-exo/application-rbac |
| Graph | Throttling | Global 130.000 istek/10 sn/app; Outlook app+mailbox başına 10.000/10 dk, 4 eşzamanlı; Teams chat mesajı gönderimi 1 rps/chat ve 1 rps/kullanıcı | [VERIFIED] https://learn.microsoft.com/en-us/graph/throttling-limits |
| Teams | Metered API | 2025-08-25'ten beri Teams API'leri ücretli/metered değil | [VERIFIED] https://learn.microsoft.com/en-us/graph/metered-api-list |
| Microsoft | API Terms | Minimum izin; veriyi reklam/pazarlama için kullanmak, yeniden satmak, gereksiz kopyalamak yasak; breach MSRC'ye bildirilir. AI eğitimi/LLM'e gönderme için **açık madde görülmedi** | [VERIFIED] https://learn.microsoft.com/en-us/legal/microsoft-apis/terms-of-use |
| IMAP/SMTP | Exchange Online | Basic auth kapalı (IMAP/POP); OAuth gerekir. SMTP AUTH basic için de emeklilik planı açıklandı | [VERIFIED] https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/deprecation-of-basic-authentication-exchange-online |
| IMAP/SMTP | Gmail | Workspace'te parola tabanlı erişim kapatıldı, OAuth'a geçiş; IMAP OAuth scope'u `mail.google.com` = restricted, yani IMAP Gmail için kaçış yolu değildir | scope [VERIFIED] https://developers.google.com/workspace/gmail/api/auth/scopes ; kapanış [UNVERIFIED] https://knowledge.workspace.google.com/admin/sync/transition-from-less-secure-apps-to-oauth |
| Slack | API Terms (2025-10-10) | Org dışına sunulan uygulama API verisiyle LLM eğitemez; bulk export ve (Data Access/RTS API) kalıcı kopya/index yasak; **Marketplace/partner anlaşması olmadan ticari dağıtım yasak** | [VERIFIED] https://slack.com/terms-of-service/api |
| Slack | Marketplace | Başvuru için ≥10 aktif workspace veya ≥20 MAU; LLM modeli, retention, residency beyanı; agent uygulamasında Slack verisi saklanmaz; önemli kararlarda insan onayı | [VERIFIED] https://docs.slack.dev/slack-marketplace/slack-marketplace-app-guidelines-and-requirements |
| Slack | Rate limit | Marketplace dışı ticari uygulamada `conversations.history/replies` 1 istek/dk, 15 kayıt; mevcut kurulumlar için 2026-03-03'ten itibaren | [UNVERIFIED] https://docs.slack.dev/changelog/2025/05/29/rate-limit-changes-for-non-marketplace-apps/ |
| Telegram | Bot limitleri | ~1 msg/sn/chat, 20/dk/grup, ~30/sn toplu; ücretli broadcast 0,1 Star/msg (≥100k Star ve ≥100k MAU) | [VERIFIED] https://core.telegram.org/bots/faq |
| Telegram | Bot Developer ToS | ML/AI için veri seti oluşturma/scraping yasak; Business bot mesajları kullanıcı yetkisi olmadan üçüncü taraf API'ye verilemez (LLM sağlayıcısı dahil düşünülmeli); spam yasak | [VERIFIED] https://telegram.org/tos/bot-developers |
| Telegram | Başlatma | Bot kullanıcıya ilk mesajı atamaz | [UNVERIFIED] |
| WhatsApp | Tech Provider | Meta business verification → App Review (`whatsapp_business_messaging`, `whatsapp_business_management` Advanced Access, 2 video) → Embedded Signup. Müşteri kendi ödeme yöntemini ekler (BSP zorunlu değil; Solution Partner kredi hattı paylaşır) | [VERIFIED] https://developers.facebook.com/docs/whatsapp/solution-providers/get-started-for-tech-providers ; https://developers.facebook.com/docs/whatsapp/embedded-signup/overview |
| WhatsApp | Onboarding limiti | 7 günde 10 yeni hesap; verification'lardan sonra 200; üstü Meta Business Partner | [VERIFIED] https://developers.facebook.com/docs/whatsapp/embedded-signup/overview |
| WhatsApp | Fiyat | Teslim edilen mesaj başına, kategori+ülke. **2026-10-01'den beri** service (serbest metin) mesajlar ve açık pencerede utility ücretli; numara başına 1.000 ücretsiz service/ay. Click-to-WhatsApp girişinde 7 güne kadar ücretsiz pencere. Meta Business Agent 2 USD/1M token. 2027-01-01 rate güncellemesi planlı | [VERIFIED] https://developers.facebook.com/docs/whatsapp/pricing |
| WhatsApp | Mesaj kuralları | Kategori bazlı opt-in; 24 saat penceresi dışında yalnız onaylı template; otomasyonda insana devir yolu zorunlu | [VERIFIED] https://whatsappbusiness.com/policy/ |
| WhatsApp | AI politikası | Ana işlevi AI olan "AI Provider" platformu kullanamaz (ülke istisnaları hariç); şirketin kendi müşterisine AI destekli hizmet vermesi "incidental" sayılır. Platform verisiyle model eğitimi yasak; yalnız şirkete özel fine-tune istisnası | [VERIFIED] https://www.facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform (son değişiklik 2026-09-23); "incidental" yorumu [UNVERIFIED] |
| WhatsApp | AI Provider ülkeleri | Brezilya ve UK ücretli; AB/AEA ücreti 2026-05-13'te bitti; **Türkiye 2026-10-15'ten itibaren listede, ücretsiz** (genel amaçlı asistan yalnız yasal zorunluluk olan yerde) | [VERIFIED] https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers.md |
| Dropbox | Production onayı | Development: 500 kullanıcıya kadar; 50 kullanıcı bağlanınca 2 hafta içinde production onayı alınmazsa yeni bağlantı donar | [VERIFIED] https://docs.dropboxapi.com/dropbox-api/docs/developer-resources/developer-guide |

## B. Sosyal medya

| Platform | Gate / limit | Yapılamayan / AI-otomasyon kuralı | Durum / Kaynak |
|---|---|---|---|
| Meta genel | Rol dışı kullanıcılar için **Advanced Access = Business Verification** + izin bazlı App Review; yıllık Data Use Checkup | — | [VERIFIED] https://developers.facebook.com/docs/graph-api/overview/access-levels |
| Meta | Access Verification (ayrı adım) emekliye ayrıldı; ancak Embedded Signup sayfası hâlâ anıyor (çelişki) | — | [VERIFIED] https://developers.facebook.com/docs/development/release/access-verification |
| Meta Platform Terms | Tech Provider: veriyi yalnız müşteri adına işler, müşteri verilerini ayrı tutar, müşteri listesi tutar; silme yükümlülükleri | Türetilmiş veri de Platform Data | [VERIFIED] https://developers.facebook.com/terms/dfc_platform_terms/ |
| Instagram publish | Professional hesap; `instagram_content_publish` / `instagram_business_content_publish`; 24 saatte 100 post (aynı sayfada carousel için 50 — tutarsız, API'den sorgulanmalı) | Yalnız JPEG; shopping tag, filtre yok; `is_ai_generated` AI beyan alanı var | [VERIFIED] https://developers.facebook.com/docs/instagram-platform/content-publishing |
| IG / Messenger mesaj | 24 saat pencere; Human Agent tag 7 gün (yalnız insan yanıtı) | Yasa gerektirdiğinde "otomatik sistem" beyanı zorunlu (CA, DE vurgulu) | [VERIFIED] https://developers.facebook.com/docs/messenger-platform/policy/policy-overview |
| Threads | 250 post/24s, 1.000 reply/24s; App Review ayrıntısı bu sayfada yok | — | [VERIFIED] https://developers.facebook.com/docs/threads/overview |
| LinkedIn | Community Management API: **yalnız tüzel kişi**, doğrulanmış şirket sayfası; Development tier (500 çağrı/gün app, 100/üye, BATCH_GET yok, 12 ay süre) → Standard tier için ikinci başvuru + screencast. LinkedIn takdiren reddedebilir; red halinde yeni app | Üye verisi CRM zenginleştirme/lead/satış için kullanılamaz, export edilemez; aktivite 48 saat, profil 24 saat saklanır | [VERIFIED] https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access ; /community-management-app-review ; /restricted-use-cases |
| LinkedIn | **Developer AI Policy** | API verisi varsayılan olarak AI prompt/eğitim girdisi **olamaz**. İstisna: uygulama kullanıcısının kendi içeriği; başkalarının içeriği yalnız önceliklendirme/sentiment/erişilebilirlik — **AI ile yanıt/içerik üretemez**. AI içerik kullanıcı müdahalesi olmadan yayımlanamaz; "AI" etiketi ve düzenleme imkânı zorunlu | [VERIFIED] https://learn.microsoft.com/en-us/linkedin/marketing/developer-ai-policy |
| YouTube | Varsayılan 100 `videos.insert` + 100 `search.list` çağrısı/gün, diğerleri 10.000 unit; kota artışı compliance audit ister. Sayfa, unverified projelerde yüklemenin private'a kısıtlı olmadığını söylüyor (eski kuraldan farklı; PoC ile teyit edilmeli) | — | [VERIFIED] https://developers.google.com/youtube/v3/determine_quota_cost ; https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits |
| TikTok posting | Audit öncesi yalnız `SELF_ONLY`, 24 saatte 5 kullanıcı, hesap private; kreatör başına ~15 post/gün | **Her postta** kullanıcı açık onayı, gizlilik elle seçilir (varsayılan yok); iç/özel araçlar kabul edilmez → otonom agent yayını mümkün değil | [VERIFIED] https://developers.tiktok.com/doc/content-sharing-guidelines ; /content-posting-api-get-started |
| TikTok Business | App review birkaç iş günü; Business Messaging için 2–4 hafta güvenlik/gizlilik incelemesi | — | [UNVERIFIED] https://business-api.tiktok.com/portal/docs/data-security-and-privacy-review/v1.3 |
| X | Pay-per-use: post okuma 0,005 USD, post yazma **0,015**, URL'li post **0,20**, DM 0,015; ayda 3M post okuma tavanı; üstü Enterprise | — | [VERIFIED] https://docs.x.com/x-api/getting-started/pricing |
| X kuralları | Otomatik yanıt/DM için açık rıza; bot hesabı belirtilir; X↔dış veri eşleştirme opt-in | AI bot yanıtlarına özel ön onay şartı help.x.com'da olabilir (403, okunamadı) | [VERIFIED] https://docs.x.com/developer-terms/policy ; automation sayfası [UNVERIFIED] https://help.x.com/en/rules-and-policies/x-automation |
| Pinterest | Trial (pin'ler yalnız sahibine görünür) → Standard: demo video + OAuth akışı | Hassas veri saklanmaz | [VERIFIED] https://developers.pinterest.com/docs/key-concepts/access-tiers/ |

### Meşru multi-tenant erişim kolaylığı (yazarın değerlendirmesi, kaynaklar yukarıda)

| Sıra | Platform | Zorluk | Ana engel |
|---|---|---|---|
| 1 | Telegram Bot | Çok düşük | Yok (ToS uyumu) |
| 2 | YouTube (varsayılan kota) | Düşük | Kota; audit yalnız artışta |
| 3 | X | Düşük onay, ücretli | Kullanım başı maliyet |
| 4 | Pinterest | Düşük-orta | Demo video |
| 5 | Threads / Instagram / FB Pages | Orta | Business verification + App Review |
| 6 | WhatsApp Cloud API | Orta | Verification + App Review + template + mesaj ücreti |
| 7 | TikTok | Yüksek | Audit, UX zorunlulukları |
| 8 | LinkedIn | Yüksek | İki kademeli takdiri onay + AI kısıtı |

**Önerilen ilk set:** Instagram + Facebook Pages (tek Meta başvurusu), YouTube; WhatsApp ayrı iş kalemi. LinkedIn başvurusu erken ama ürün vaadine konmadan; TikTok ertelenir.

## C. Reklam ve analitik

| API | Gate | Limit / kural | Durum / Kaynak |
|---|---|---|---|
| Google Ads | Developer token: Test → Explorer (çoğunlukla otomatik) → Basic (brand verification) → Standard (manuel audit, 10 iş günü) | 2.880 / 15.000 / sınırsız operasyon/gün | [VERIFIED] https://developers.google.com/google-ads/api/docs/api-policy/access-levels |
| Google Ads RMF | Yalnız Standard access'te; full-service araç kampanya oluşturma+yönetim+raporlama asgari özelliklerini karşılamalı; internal tool muaf | Değişiklikte Tool Change formu | [VERIFIED] https://developers.google.com/google-ads/api/docs/api-policy/rmf |
| Meta Marketing | Limited (yalnız geliştirme) → Full + `ads_management` Advanced Access: App Review; son 15 günde ≥500 başarılı çağrı, hata <%15 | Önce pilot trafik gerekir | [VERIFIED] https://developers.facebook.com/docs/marketing-api/overview/authorization |
| GA4 Data API | OAuth verification (analytics scope sınıfı ayrıca teyit edilmeli) | 200.000 token/gün/property, 40.000/saat, proje başı 14.000/saat | [VERIFIED] https://developers.google.com/analytics/devguides/reporting/data/v1/quotas |
| Search Console | OAuth | 1.200 QPM/site; URL inspection 2.000/gün/site | [VERIFIED] https://developers.google.com/webmaster-tools/limits |
| Merchant API | Content API for Shopping 2026-08-18'de sunset, 2027 başında tamamen kapanır → yalnız Merchant API | — | [VERIFIED] https://developers.google.com/shopping-content/guides/deprecation-and-sunset |
| Google offline / enhanced conversions | Yeni uygulamalar **Data Manager API** kullanmalı (Google Ads API yolu 2026-06-15'te yeni kullanıcılara kapandı) | — | [UNVERIFIED] https://developers.google.com/ads/blog/posts/2026/05/changes-to-offline-click-conversion |
| Meta Conversions API | Müşteri kendi Events Manager token'ını üretirse App Review gerekmez; partner modeli farklı şartlı | Hashlenmiş PII → KVKK | [VERIFIED] https://developers.facebook.com/docs/marketing-api/conversions-api/get-started |

## D. E-ticaret ve pazaryerleri

| Platform | Erişim modeli | Kısıtlar | Durum / Kaynak |
|---|---|---|---|
| Shopify public app | App Store review; yeni public app **yalnız GraphQL Admin API**; ücretler Shopify Billing ile (off-platform billing yapan app store'da dağıtılamaz) | — | [VERIFIED] https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements |
| Shopify veri | Public app: protected customer data için review; custom app: review'suz (level 2 mağaza planına bağlı) | — | [VERIFIED] https://shopify.dev/docs/apps/launch/protected-customer-data |
| Shopify API Terms | §2.3.24: API/Merchant verisi (anonim/türetilmiş dahil) **AI/ML eğitim, fine-tune, iyileştirme** için yazılı izin/merchant rızası olmadan kullanılamaz; ana amacı veriyi üçüncü tarafa aktarmak olan app izne tabi | — | [VERIFIED] https://www.shopify.com/legal/api-terms |
| Shopify versiyon | Çeyreklik sürüm, ≥12 ay destek | Çeyreklik bakım işi | [VERIFIED] https://shopify.dev/docs/api/usage/versioning |
| Shopify gelir payı | Ömür boyu ilk 1M USD %0, sonrası %15 (kayıt şartı) | — | [UNVERIFIED] https://shopify.dev/docs/apps/launch/distribution/revenue-share |
| WooCommerce | Mağaza bazlı consumer key/secret; `/wc-auth/v1/authorize` akışı. Merkezi onay yok | Rate limit mağaza hosting'ine bağlı (çıkarım [UNVERIFIED]) | [VERIFIED] https://woocommerce.github.io/woocommerce-rest-api-docs/ |
| Amazon SP-API | Public developer kaydı + review; PII (restricted role) için iki fazlı inceleme + mimari görüşme; ek sorulara 5 gün içinde yanıt | — | [VERIFIED] https://developer-docs.amazon/sp-api/docs/register-as-a-public-developer |
| Amazon DPP | PII teslimattan sonra en çok 30 gün; AES-128+, yıllık pentest, kritik açık 7 gün; olay 24 saatte bildirilir; audit hakkı | LLM bağlamına PII koymak bu kurallara tabi | [VERIFIED] https://sellercentral.amazon.com/mws/static/policy?documentType=DPP&locale=en_US |
| Amazon ücret | 2026 için duyurulan yıllık 1.400 USD + GET ücretleri iptal edildiği aktarılıyor | — | [UNVERIFIED] https://ppc.land/amazon-drops-sp-api-fees-after-developer-pushback/ |
| Trendyol | Satıcı başına supplierId + API key/secret (Basic Auth); `User-Agent: {satıcıId} - {Entegratör}` zorunlu; ayrı STAGE | 50 istek/10 sn/endpoint; ayrıca 2026-09-14'ten beri satıcı seviyesine göre dakikalık grup limitleri (ör. stok-fiyat 350–2.000, sipariş çekme 30–100) | [VERIFIED] https://developers.trendyol.com/docs/2-authorization ; /1-servis-limitleri |
| Trendyol entegratör onayı | Resmi entegratör başvuru süreci bulunamadı | Sözleşme/partnerlik şartı satıcı destekten teyit | [UNVERIFIED] |
| Hepsiburada | Satıcı panelinden entegratör bazlı kimlik; test (SIT) ortamında akışların tamamlanması istendiği aktarılıyor; portal 403 | IP başına katalog 180/dk, ürün güncelleme 100/dk (resmi duyuru, arama özeti) | [UNVERIFIED] https://developers.hepsiburada.com/tr/changelogs/hepsiburada-entegrasyon-bf-onceki-hazirlik-duyurusu |
| N11 | REST (appKey/appSecret başlıkları), bazı servisler SOAP olabilir; anahtar satıcı panelinden | Rate limit resmi olarak bulunamadı; ürün yükleme 1.000 SKU/istek | [UNVERIFIED] https://developer.n11.com/documentation/n11-marketplace-entegrasyonu/urun-yukleme/ |

## E. Türkiye: finans ve uyum (hukuki görüş değildir)

| Konu | Bulgu | Durum / Kaynak |
|---|---|---|
| e-Fatura zorunluluğu | Brüt satış hasılatı 2022+ dönemlerde ≥3M TL; e-ticaret/internet ilan-reklam aracılığı ve gayrimenkul/taşıt işlemlerinde ≥500K TL; ayrıca sektör bazlı zorunlular (EPDK, ÖTV III, hal, sağlık, otel, şarj ağı vb.) | [VERIFIED] https://ebelge.gib.gov.tr/dosyalar/tebligler/Guncel_Sekli_ile_509_Sira_No'lu_VUK_Genel_Tebligi.pdf (yayımdaki metin; sonraki değişiklikler için teyit) |
| e-İrsaliye | e-Fatura kayıtlı ve 2021+ hasılat ≥10M TL ile sektör bazlı mükellefler | [VERIFIED] aynı tebliğ |
| e-Arşiv 2026 | Tutar sınırı kalmadan e-Arşiv zorunluluğu aktarılıyor | [UNVERIFIED] https://cdn.gib.gov.tr/api/gibportal-file/file/getFileResources?objectKey=arsiv%2Fyardim-kaynaklar%2Finfografikler%2Fpdfs%2F2025_e_arsiv_fatura.pdf |
| e-Defter | 2025-01-01'den itibaren bilanço esasındakiler ve e-Fatura zorunluları; uyumlu yazılım gerekir | [UNVERIFIED] https://cdn.gib.gov.tr/api/gibportal-file/file/getFileResources?objectKey=arsiv%2Fyardim-kaynaklar%2Finfografikler%2Fpdfs%2Fe_defter.pdf |
| Kullanım yöntemleri | (1) GİB Portal, (2) GİB izinli **özel entegratör**, (3) **doğrudan entegrasyon** (mükellefin kendi sistemi, başvuru+test, ≤1 yıl) | [VERIFIED] aynı 509 tebliği §V.1 |
| Yazılım satıcısı | Başkaları adına e-belge iletme hizmeti yalnız özel entegratör izniyle (BİS raporu + denetim). Pratik yol: **bir özel entegratörün API'sine bağlanmak**. Private kurulumda müşteri kendi doğrudan entegrasyon iznini alabilir | İzin şartı [VERIFIED] aynı tebliğ; "pratik yol" çıkarım |
| Entegratör örnekleri / ticari model | Lisanslı liste ebelge.gib.gov.tr'de (liste sayfası açılamadı). Yaygın model kontör/belge başı + yıllık paket | [UNVERIFIED] https://birfatura.com/ozel-entegrator-firmalari/ |
| Paraşüt | REST v4, OAuth 2.0; client id/secret destekten istenir; e-Fatura/e-Arşiv uçları | [UNVERIFIED] https://devhub.parasut.com/ (403) |
| BizimHesap | Satıcıya ait "Entegrasyon API" dokümanı var (eski görünüyor) | [UNVERIFIED] https://apidocs.bizimhesap.com/ |
| Logo / Netsis / Mikro | REST/servis katmanları ürün ailesi, sürüm ve ek lisansa bağlı; çoğunlukla on-prem | [UNVERIFIED] https://yzuzman.com/blog/logo-mikro-netsis-erp-yapay-zeka-entegrasyonu |
| Luca | Kamuya açık REST API bulunamadı; dosya aktarımı | [UNVERIFIED] https://www.keydal.tr/blog/luca-entegrasyonu-rehberi |
| iyzico | Pazaryeri modeli: alt üye işyeri onboarding API, sepet bazlı paylaştırma, onayla hakediş | [UNVERIFIED] https://docs.iyzico.com/urunler/pazaryeri/pazaryeri-entegrasyonu/alt-uye-olusturma |
| PayTR | iFrame, Link, Direct API, Platform Transfer, iade, durum sorgu; auth modeli okunmadı | [VERIFIED] https://dev.paytr.com/ |
| Param | POS + pazaryeri alt üye servisleri | [UNVERIFIED] https://dev.param.com.tr/en/api/postman |
| Ödeme genel | Mağaza başına merchant sözleşmesi/anahtar; ürün para akışına aracılık ederse 6493 lisans sorusu doğar; kart verisi alınmaz (hosted/iFrame, PCI DSS kapsamı) | [UNVERIFIED] (çıkarım) |
| Açık bankacılık | Hesap bilgisi hizmeti 6493 m.12/1-g; TCMB izinli kuruluş (HBHS) + BKM API Geçidi. Banka ekstresinin ticari müşteriye kendi sistemi için verilmesi ÖHVPS dışı; standart dışı aracılık lisans gerektirebilir. ÖHVPS 2.0.0 2026'da. **Yol: lisanslı aggregator ile anlaşma ya da müşterinin banka-kurumsal ekstre servisi** | [UNVERIFIED] https://www.tcmb.gov.tr/wps/wcm/connect/d60cc679-ce04-4941-b310-b3788b6f3540/Odeme+Hizmetlerinde+Veri+Paylasim+Servislerine+Iliskin+Rehber.pdf ; https://tcmb.gov.tr/wps/wcm/connect/TR/TCMB+TR/Main+Menu/Duyurular/Basin/2026/DUY2026-13 |
| KVKK yurt dışı aktarım (m.9, 7499 sonrası) | (a) m.5/6 şartı + yeterlilik kararı; (b) yoksa m.5/6 şartı + uygun güvence (standart sözleşme, BCR, taahhütname+Kurul izni; kamu anlaşması); (c) yalnız **arızi** hallerde istisnalar (bilgilendirilmiş açık rıza dahil). Yani sürekli LLM/bulut aktarımı açık rızaya dayandırılamaz | [VERIFIED] https://www.mevzuat.gov.tr/mevzuatmetin/1.5.6698.pdf |
| Standart sözleşme | İmzadan itibaren **5 iş günü** içinde Kuruma bildirim; metin değiştirilmez; veri işleyen de yükümlü olabilir | Bildirim süresi [VERIFIED] aynı kanun; ayrıntı [UNVERIFIED] https://www.kvkk.gov.tr/Icerik/8170/ |
| Veri işleyen (m.12) | Veri sorumlusu, işleyenle güvenlik tedbirlerinden **müştereken** sorumlu; işleme amacı dışında kullanım yasak; ihlal en kısa sürede bildirilir. SaaS satıcısı müşteri verisinde veri işleyendir → DPA, alt işleyen listesi (LLM sağlayıcıları) | m.12 [VERIFIED] aynı kanun; rol nitelemesi çıkarım |
| VERBİS | Muafiyet: <50 çalışan **ve** <100M TL bilanço (ana faaliyet özel nitelikli veri değilse); özel nitelikli ana faaliyette <10 ve <10M TL | [VERIFIED] https://www.kvkk.gov.tr/Icerik/8577/kisisel-verileri-koruma-kurulunun-04-09-2025-tarihli-ve-2025-1572-sayili-kararinin-uygulama-esaslarina-iliskin-kamuoyu-duyurusu |
| KVKK ve üretken AI | Kurumun ÜYZ rehberi ve 2026 işyeri kılavuzu; yurt dışı ÜYZ'ye aktarım m.9'a tabi | [UNVERIFIED] https://www.kvkk.gov.tr/SharedFolderServer/CMSFiles/MTY5MjNmNmIwZWY3YTE.pdf |

---

## F. Sentez

### F1. İlk sürüm için düşük onay riskli (gerçekçi)
| Entegrasyon | Not |
|---|---|
| Microsoft 365 (delegated; Graph mail/takvim/dosya) | Publisher verification ücretsiz; müşteri admin consent |
| Gmail `gmail.send` (yalnız gönderim; sensitive, CASA yok), Drive `drive.file` | Dış kullanıcıya agent ile sunulacaksa MCP Addendum etkisi ayrıca değerlendirilmeli |
| Generic IMAP/SMTP (Google/Microsoft dışı sunucular) | Parola saklama riski |
| Telegram Bot | |
| Trendyol, WooCommerce | Satıcının kendi anahtarı; Shopify için önce custom app |
| Bir e-belge özel entegratörü, bir Türk ödeme sağlayıcısı | Ticari anlaşma gerekir |
| Search Console, GA4 | Google brand/sensitive verification |
| Meta Conversions API (müşteri token'ı) | |

### F2. Uzun süreli — başvurusu erken başlatılacaklar
| İş | Gating adımları |
|---|---|
| Meta (IG/FB/WhatsApp/Ads) | Tüzel kişi + domain + privacy policy → Business Verification → çalışan prototip + screencast → App Review (izin bazlı Advanced Access) → Marketing API için 15 günde 500 çağrı → yıllık Data Use Checkup |
| Google restricted (Gmail okuma, geniş Drive) | Domain/brand verification → demo video → restricted verification (haftalar) → CASA (yıllık) → MCP uyumlu mimari (2027-02-01) → 2027-04 fiyat bütçesi |
| Google Ads | Brand verification → Basic → (RMF hazırsa) Standard audit |
| LinkedIn | Partner/şirket sayfası → Development (12 ay) → Standard başvurusu |
| Amazon SP-API PII | DPP kontrolleri (şifreleme, pentest, retention) önce hazır olmalı |
| Slack | Marketplace için önce 10 workspace (tavuk-yumurta) |
| TikTok audit; Dropbox production (50 kullanıcıdan önce hazır ol) | |

### F3. Yüksek riskli / kaçınılacak / ertelenecek
- Slack mesaj geçmişini kalıcı index'e almak (ToS yasağı).
- LinkedIn verisiyle AI yanıt üretimi, lead/CRM zenginleştirme.
- WhatsApp'ta "genel amaçlı AI asistan" konumlandırması.
- TikTok'ta insansız otonom yayın.
- Kendi özel entegratörlüğünü ya da kendi HBHS lisansını başlangıçta hedeflemek.
- Scraping / resmi olmayan API'ler (tüm platformlar).
- X: kullanım başı maliyet, özellikle linkli post (0,20 USD) — müşteriye yansıtılmadan sunulmamalı.

### F4. Mimari sonuçlar
1. **Connector başına politika motoru:** her veri parçasında kaynak etiketi (provenance); "LLM'e girebilir mi / üretimde kullanılabilir mi / eğitim / embedding / TTL" kuralları kod olarak. Tek tip "her şeyi data lake + vector store" tasarımı Google (30 gün GTI), Slack (index yasağı), LinkedIn (24–48 saat; AI yasağı), Amazon (30 gün PII), Shopify (eğitim yasağı) ile çatışır.
2. **MCP istemcisi birinci sınıf olmalı** ve AI-agent OAuth client'ı klasik client'tan ayrı olmalı (Google). Google verisi üzerindeki memory/embedding için 30 günlük yeniden üretim/silme döngüsü tasarlanmalı.
3. **OAuth app sahipliği iki modlu:**
   - SaaS: merkezi, bizim adımıza doğrulanmış uygulamalar.
   - Private: müşteri kendi app'ini kaydeder (BYO client id/secret). Google/Microsoft'ta internal uygulama verification/CASA yükünü büyük ölçüde kaldırır ve Google internal-use exception'a açılabilir (koşul: üçüncü tarafla erişim paylaşılmaması — bizim uzaktan yönettiğimiz kurulumun uygun olup olmadığı **açık soru**).
   - Meta, LinkedIn, TikTok, Google Ads'te müşteri başına app kaydı her müşteriyi review'a sokar; private kurulumda bile merkezi app + merkezi OAuth broker/relay daha gerçekçi olabilir; bu, "veri şirket dışına çıkmaz" vaadini ve yurt dışı aktarım analizini etkiler. (Çıkarım [UNVERIFIED].)
4. **Onboarding'de admin adımı:** Microsoft admin consent + RBAC for Applications, Google DWD/trust — ürün içinde rehberli kurulum.
5. **Agent yazma eylemleri:** varsayılan insan onayı (Google granüler onay, LinkedIn düzenleme zorunluluğu, TikTok onayı, WhatsApp insana devir); "AI" beyanı alanı kanal bazında.
6. **LLM sağlayıcıları = alt işleyen:** eğitimsiz/retention'sız sözleşme, yazılı flow-down (Google, LinkedIn), KVKK m.9 güvencesi (standart sözleşme), tenant bazlı model/bölge seçimi.
7. **Maliyet ölçümü (metering)** ilk günden: WhatsApp mesajı, X yazma, Google Workspace istekleri tenant bazında.
8. **Sürüm bakımı:** Shopify/LinkedIn/Meta versiyonları periyodik kırılır; connector bakımı kalıcı kapasite ister.

## Açık / doğrulanmamış kalemler
- Google: 30 gün kuralının RAG index'i ve "user data" ayrımına pratik uygulanışı; non-restricted scope (`drive.file`, `gmail.send`) kullanan üçüncü taraf agent'a MCP zorunluluğunun kapsamı; private/managed kurulumda internal-use exception; Gmail MCP için güncel onay süreci. Addendum bir gün önce değişti → yeniden okunmalı.
- CASA güncel fiyatı; Calendar/Analytics scope sınıfları.
- Slack rate limit'in 2026-03 uygulaması; X automation sayfası; TikTok Business; Google Data Manager geçişi.
- Trendyol entegratör şartı, Hepsiburada/N11 resmi limit ve süreç; Türk muhasebe yazılımları API'leri; iyzico/Param ayrıntıları; özel entegratör listesi ve fiyatları; açık bankacılık aggregator seçenekleri; e-Defter/e-Arşiv güncel eşikler.
