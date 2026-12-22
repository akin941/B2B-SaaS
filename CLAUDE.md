# CLAUDE.md — AI Business OS

Bu dosya, bu depoda çalışan her ajan için bağlayıcı kuralları tutar. Kısa kalmalıdır; ayrıntı `docs/` altındadır. Değişen durum (görev listesi, ölçümler) buraya yazılmaz.

## Proje

Sektörden bağımsız, AI-native bir işletme platformu. TypeScript modular monolith, PostgreSQL. Tek insan geliştirici ve ürün sahibi; kod AI ajanlarıyla yazılır.

- Kararlar: `docs/architecture/DECISION_REVIEW.md` (kanonik) ve `docs/decisions/adr/`.
- Ne yapılacak: `docs/roadmap/M1_BACKLOG.md`. Kapsam: `docs/product/PRD.md`. Model: `docs/data/DOMAIN_MODEL.md`.
- Nasıl çalışılır: `docs/process/DEVELOPMENT_WORKFLOW.md`.

## Değişmez kurallar

1. **Depo herkese açıktır.** Sır, API anahtarı, kimlik bilgisi, müşteri verisi, gerçek kişi veya şirket verisi depoya girmez; commit mesajına, PR'a, issue'ya ve loga da yazılmaz. Pilot şirketin adı ve iç sistemine ait hiçbir şey depoda yer almaz ("pilot şirket", "mevcut iç sistem" denir).
2. **Çekirdek sektörden bağımsızdır.** Çekirdek paketlerde sektöre özgü ad, alan veya iş kuralı bulunmaz. Sektör dili yalnız pack verisinde etiket olarak yaşar. Nötr adlar: Account, Contact, Project, Task, Document, DocumentRequest, Review.
3. **İş modülleri AI'dan habersizdir.** Modül kodunda agent, prompt, model veya framework tipi bulunmaz; modül yalnız manifest dışa verir. AI Core hiçbir agent framework'ünü import etmez. Framework tipleri bağdaştırıcı sınırını geçmez (`docs/ai/RUNTIME_BOUNDARIES.md`).
4. **İş verisine giden tek yol ToolExecutor'dır.** Model SQL yazmaz, veritabanına bağlanmaz. "Executed" durumunu yalnız backend yazar.
5. **Her tenant tablosu `tenant_id` taşır ve RLS zorunludur.** Uygulama rolü RLS'i atlayamaz. Tenant bağlamı transaction kapsamında kurulur.
6. **Yetki koda gömülmez, prompt'a hiç emanet edilmez.** Karar tek politika motorundan çıkar.
7. **Olgun kütüphane varken framework yazılmaz.** Yeni bağımlılık: izin verici lisans, sabit sürüm, kendi dar portumuzun arkasında. Bağımlılık değişikliği kendi commit'inde ayrılır (`chore(deps): …`); ad, tam sürüm, lisans ve yayın tarihi görev kaydına yazılır; lockfile değiştiği için her zaman kritik yol sayılır `[Koordinatör kararı]`.
8. **Ürün API harcaması ayda en fazla 150 USD.** Önce sahte model, sonra Haiku, en son Sonnet. CI'da AI testleri kayıtlı yanıtlarla koşar. Canlı model çağıran her koşum harcamasını kaydeder.
9. **Yalnız sentetik veri.** Geliştirme ve testte gerçek veri kullanılmaz.
10. **Yerel geliştirme dış altyapıya bağlı değildir.** Docker Compose ile yerelde çalışır.

## Çalışma düzeni

- Her görev kendi dalında ve worktree'sinde; küçük PR; hedef dal `next`. `main` ve `next` korumalıdır, doğrudan push yoktur.
- **Uygulama, test doğrulaması ve bağımsız inceleme farklı ajanlardadır.** İnceleyen ajan yazarın bağlamını görmez.
- **`next`:** `gate` yeşil ve bağımsız inceleme engelsiz ise koordinatör birleştirir; dal silinir.
- **Kritik yol** (tenancy ve RLS, yetkilendirme, migration ve veritabanı rolleri, sır yönetimi, CI güvenlik kapıları ve seçim betiği, depo ayarları, üretim ve deployment): dosya yoluna göre otomatik sınıflandırılır; `next`'e girmeden önce ayrı bir kritik incelemeden geçer.
- **`main` owner'ın onayladığı durumdur.** Artım sonunda `next` → `main` terfi PR'ı kanıt paketiyle owner'a sunulur. Kritik yola dokunan terfiyi **ajanlar ve koordinatör birleştirmez**; `owner-approved` etiketini yalnız owner koyar.
- Tek GitHub hesabı vardır: ajan incelemesi insan onayı gibi gösterilmez; sahte onay veya kapıyı aşan çözüm kurulmaz.
- Bir kapıyı geçmek için test atlanmaz, zayıflatılmaz, `skip`/`only` eklenmez. Kapı dosyasını değiştiren PR kritiktir.
- Her kapı iki yönde kanıtlanır: bilerek eklenen ihlalde kırmızı, temiz girdide yeşil.
- "Bitti" demek için kanıt gerekir: çalıştırılan komut ve çıktısının özeti.
- Aynı hatayı bulan ikinci ajan düzeltme yazmaz; koordinatöre bildirir.

## Dil

Kod, tanımlayıcılar, API ve commit mesajları İngilizce. Arayüz Türkçe ve İngilizce (tam Türkçe karakter desteği). Dokümantasyon Türkçe, teknik terimler İngilizce.

## Karar gerektiren durumlar

Şunlarda dur ve owner'a sor: yeni ücretli servis veya sağlayıcı; bütçe aşımı; kabul edilmiş bir kararın değişmesi; geri alınamaz veya veri kaybettiren işlem; üretim ortamı; depo görünürlüğü ve koruma ayarları; kapsam dışı sayılan bir işlevin eklenmesi.
