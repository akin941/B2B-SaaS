# Development Workflow — Hedefli CI, Merge Train ve Agent Swarm

Durum: Proposed — owner kararı D-108 ile güncellendi, 2026-12-22

Owner'ın önerisi: CI her PR'da tam paketi koşmasın, yalnız değişikliğin etkilediğini koşsun; PR'lar tek tek değil tren hâlinde doğrulanıp birleştirilsin; kod tarafı agent swarm ile ilerlesin. Bu doküman öneriyi değerlendirir ve somut bir işleyişe çevirir. Kanıt ve ayrıntı: [`../research/notes/14-ci-velocity-and-agent-swarm.md`](../research/notes/14-ci-velocity-and-agent-swarm.md). Süre hedeflerinin hiçbiri ölçülmemiştir; ölçülecek hedeflerdir.

## 0. Ekip modeli (owner kararı, D-108)

Tek insan geliştirici ve ürün sahibi vardır; kod Claude Code ve paralel ajanlarla üretilir; ChatGPT bağımsız mimari değerlendirme ve teknik inceleme desteği verir. Bu işleyişin bütün kuralları tek bir gerçeğe göre okunmalıdır: **kıt kaynak kod değil, tek insanın dikkatidir.**

- İnsan yalnız şunlara bakar: kararlar ve ADR onayı; yüksek riskli değişiklikler (yetki, tenancy, migration, finansal kural, kapı dosyaları); pilot geri bildirimi; üretim ve olaylar.
- Diğer her şey kapılar ve ajan incelemesiyle birleşir. Kapıların sağlamlığı bu yüzden pazarlık konusu değildir (§4).
- İnsan incelemesi bekleyen iş sayısı sınırlıdır; sınır dolunca ajanlar düşük riskli işe yönlendirilir. Sınır ilk artımlarda ölçülerek belirlenir.
- Kodlama ajanları üretim kimlik bilgisi ve müşteri verisi tutmaz.
- Bağımsız incelemenin ne zaman ve hangi kurallarla yapılacağı: [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md) §7.
- Hızın nasıl ölçüleceği ve takvimin nasıl üretileceği: [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md) §8.

## 0.1 Otonom işleyiş (owner kararı, D-112)

Geliştirme otonom yürür; görev veya PR başına owner onayı beklenmez. Durulacak yerler yalnız gerçek blokajlar ve ürün sahibinin kararını gerektiren durumlardır.

**Roller ayrıdır.** Bir görevde uygulamayı yazan ajan, testleri doğrulayan ajan ve bağımsız inceleyen ajan aynı ajan değildir. İnceleyen ajan yazarın bağlamını görmez; yalnız görev tanımını ve diff'i görür.

**İki dal, iki kapı.**

| Dal | Anlamı | Nasıl ilerler |
|---|---|---|
| `next` | Sürekli bütünleştirilen durum. Görev dalları buraya birleşir | Görev PR'ı: zorunlu durum kontrolü `gate` yeşil **ve** bağımsız inceleyen ajanın raporunda engel yok ise koordinatör birleştirir; görev dalı silinir |
| `main` | **Owner'ın onayladığı durum.** Üretim yalnız buradan çıkar | Terfi PR'ı (`next` → `main`): içinde kritik yola dokunan değişiklik yoksa koordinatör birleştirir; varsa owner onayı gerekir |

**Kritik yol:** tenancy ve RLS; yetkilendirme ve politika motoru; veritabanı migration'ları ve rolleri; sır ve anahtar yönetimi; CI güvenlik kapıları ve seçim betiği; dal koruması ve depo ayarları; üretim ortamı ve deployment. Sınıflandırma dosya yoluna göre **otomatik** yapılır (`scripts/ci/` altındaki liste); ajanın kanaatine bırakılmaz. Listeyi değiştiren değişiklik de kritiktir.

Kritik bir görev PR'ı `next`'e birleşmeden önce standart incelemeye ek olarak **ayrı bir kritik incelemeden** geçer: yazarın bağlamını görmeyen ikinci bir ajan, yalnız güvenlik ve geri alınabilirlik açısından inceler. Bu inceleme owner onayının yerine geçmez; yalnız `next`'in sağlam kalmasını sağlar.

**Terfi ve owner onayı.** Artım sonunda `next` → `main` terfi PR'ı açılır. PR'ın gövdesi kanıt paketidir: ne değişti, hangi karara dayanıyor, hangi riskler var, hangi testler ve kapılar geçti (komut ve çıktı özetiyle), incelemeler ne buldu, hangi noktalar owner'ın dikkatini istiyor. Teknik ayrıntı yalnız karar için gerekli olduğu kadar verilir. `main` üzerindeki zorunlu `promotion-guard` kontrolü, fark kritik yola dokunuyorsa PR'da owner'ın koyduğu `owner-approved` etiketi olmadan yeşile dönmez. Böylece kritik bir değişiklik `main`'e yanlışlıkla otomatik birleşemez. Owner onayı reddederse düzeltme `next` üzerinde yapılır.

Bu düzenin gerekçesi: M1'de görevlerin çoğu kritik yola dokunur ve birbirine bağımlıdır. Her kritik PR owner'ı bekleseydi geliştirme dururdu; hiçbiri beklemeseydi onay mekanizması kalmazdı. `next` geliştirmeyi akıtır, `main` onayı korur ve owner'ın incelemesi artım başına bir kez olur.

**Tek GitHub hesabı.** PR'ı açan kimlik kendi PR'ını onaylayamaz; bu yüzden GitHub'ın "zorunlu onay" kuralı kullanılmaz ve kullanılıyormuş gibi gösterilmez. Ajan incelemesi PR'da açıkça "ajan incelemesi" olarak kaydedilir; insan onayı sayılmaz. `promotion-guard` yanlışlıkla birleşmeyi teknik olarak engeller; kasıtlı aşmayı engelleyemez, çünkü koordinatör ve ajanlar owner'la aynı hesapla çalışır ve etiketi teknik olarak koyabilirler. Koymazlar: `owner-approved` etiketini yalnız owner koyar; owner onayını sohbetten verirse koordinatör etiketi, owner'ın cümlesini PR'a alıntılayarak koyar. Bu sınır gizlenmez; ikinci bir hesap veya GitHub App kimliği eklendiğinde teknik zorlamaya çevrilir.

**Yapılmayacaklar:** sahte bağımsız onay; bir kapıyı geçmek için testi atlamak, devre dışı bırakmak veya zayıflatmak; bir değişikliğin geçebilmek için bir kapıyı zayıflatması veya gevşetmesi (kural kaldırmak, kendine istisna eklemek, eşik düşürmek); korumalı dala doğrudan push. Kapıyı onu gerektiren görevle birlikte eklemek veya genişletmek (yeni kontrol ve işi; yeni tablonun migration'ı ile allowlist'e eklenmesi) olağandır. Kapı dosyasındaki her değişiklik kritik yolda kalır. (Kuralın bu hâlini owner onayladı, 2026-12-22.)

**Depo herkese açıktır (D-113).** Sır, kimlik bilgisi, müşteri verisi ve pilot şirkete ait hiçbir şey depoya girmez; sır taraması her PR'da koşar. Fork'lardan gelen PR'lar sırlara erişemez ve otomatik birleşmez; iş akışlarında `pull_request_target` kullanılmaz. Dal koruması açık depoda ücretsizdir.

**Altyapı.** Yerel geliştirme Hetzner'e ve Cloudflare'e bağlı değildir; ikisi yalnız gerçekten deployment gerektiğinde devreye alınır. Runtime PoC'si ayrı bir Anthropic workspace'i ve ayrı bir API anahtarıyla koşar; bakiye ve harcama sınırı koşumdan önce doğrulanır ve bütçe aşılmaz.

**Raporlama.** İlk üç artımın sonunda gerçek geliştirme hızı, CI süreleri, ajan performansı ve insan müdahalesi ihtiyacı raporlanır ([DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md) §8).

## 1. Değerlendirme

Öneriye katılıyorum; darboğaz teşhisi doğru. Önceki projede yavaşlığın üç kaynağı vardı: her PR'da tam paket, dalın güncel olması zorunluluğu yüzünden seri merge ve merkezi defterlerde sürekli çakışma. Üçü de tasarımla kaldırılabilir.

Üç kayıtla:

1. **Hedefli test bir hız aracıdır, güvenlik aracı değildir.** Tenant izolasyonu ve yetki paketi her PR'da tam koşar; hedefleme bunlara uygulanmaz.
2. **Hedefleme yanlış beyan edilmiş bağımlılıkları kaçırır.** Bu yüzden kaçan hata tren, merge sonrası ve gecelik katmanlarda yakalanır ve her kaçak ölçülür.
3. **Swarm'ın sınırı ajan sayısı değildir.** Sınır; görevlerin birbirinden bağımsızlığı, inceleme kapasitesi ve merge hattıdır. Çekirdek mimari, yetki ve tenancy kodu paralelleşmez.

## 2. CI katmanları

| Katman | Ne koşar | Ne zaman | Hedef (ölçülecek) |
|---|---|---|---|
| 0 Yerel (ajan) | Tip kontrolü, lint, değişen dosyalarla ilgili testler | İşi bitirmeden önce | 2–3 dakikanın altı |
| 1 PR kapısı | Tip kontrolü, lint, modül sınır denetimi, **etkilenen** birim ve modül entegrasyon testleri, **tam** tenant sızıntı ve yetki paketi, migration denetimi (migration varsa), sır taraması, test kurcalama denetimi | Açık PR'a her push; eski koşum iptal edilir. PR'ı olmayan dalda yalnız sır taraması | p50 ≤ 5 dk, p90 ≤ 10 dk |
| 2 Tren kapısı | Birleşik ağaç üzerinde: build, modüller arası entegrasyon, E2E duman testi ve etkilenen etiketler, AI yüzeyi değiştiyse küçük canlı eval seti | Her tren | ≤ 15 dk |
| 3 Merge sonrası | **Tam paket**: bütün birim, entegrasyon ve E2E; image build | Her tren birleşmesi | ≤ 30 dk |
| 4 Gecelik / istek üzerine | Önbelleksiz tam koşum, tam eval, sıfırdan ve önceki sürümden migration, kapıların pozitif/negatif kontrolleri, kararsız test tespiti | Zamanlanmış | Sabaha hazır |

### Tam paketi zorunlu kılan değişiklikler

Aşağıdakilerden birine dokunan PR hedeflemeye girmez, tam paketle doğrulanır ve trene tek başına girer:

- Lockfile, workspace ve kök paket tanımı; build, test, lint ve sınır denetimi yapılandırmaları.
- CI iş akışları, CI betikleri, Dockerfile ve compose dosyaları.
- Veritabanı migration'ı, şema tanımı, RLS politikası.
- Yetkilendirme, kimlik doğrulama, tenancy, oturum ve audit kodu.
- Paylaşılan çekirdek paketler (sözleşmeler, veritabanı, test altyapısı).
- Modül manifesti ve kayıt (registry).
- Yeni veya silinen paket; paket bağımlılığı değişikliği.
- Hiçbir pakete ait olmayan dosya. **Bilinmeyen = tam paket.**

Bu seçim tek bir küçük betikte yaşar ve betiğin kendisi testlidir: her kural için bilerek ihlal eden bir örnekte tam paketi seçtiği, temiz örnekte seçmediği gösterilir.

### Hedeflemenin kaçırdıkları ve yakalandıkları yer

| Kaçan hata | Yakalayan katman |
|---|---|
| İki PR ayrı ayrı yeşil, birlikte kırık | Tren kapısı |
| Bağımlılık grafiğinde görünmeyen çalışma zamanı bağımlılığı | Merge sonrası tam paket |
| Yanlış önbellek isabeti | Gecelik önbelleksiz koşum |
| Test sırası veya paylaşılan veritabanı durumu | Merge sonrası, gecelik |
| Kod değişmeden model davranışının kayması | Gecelik eval |

**Kaçak ölçümü:** merge sonrası veya gecelik katmanda kırılan her test için, ilgili PR'ın etkilenen kümesinde olup olmadığına bakılır. Değilse bu bir grafik veya kural hatasıdır ve düzeltilmeden kapanmaz.

**Gölge dönem:** ilk artımlarda hedefleme hesaplanır ve raporlanır, ama tam paket koşmaya devam eder. Depo küçükken tam paket ucuzdur; kaçak ölçümü temiz çıkınca hedefleme kapıya alınır.

## 3. Merge train

GitHub'ın yerleşik merge queue özelliği, kişisel hesaptaki özel depoda ve Team planındaki özel organizasyon depolarında kullanılamıyor; özel depo için Enterprise Cloud gerekiyor (not 14, doğrulandı). Seçenekler:

| Seçenek | Maliyet | Artı | Eksi |
|---|---|---|---|
| A. Mergify Free | Ücretsiz (en çok 5 katkıcı) | Toplu doğrulama ve hata durumunda ikiye bölerek arama hazır | Üçüncü taraf uygulamaya özel depoda yazma yetkisi; kişisel özel depoda çalıştığı doğrulanmadı |
| B. Organizasyon + Enterprise Cloud | Kullanıcı başına aylık $21 | Yerleşik, ek uygulama yok | Ücret; az koltukla satın alma koşulu doğrulanmadı |
| C. Kendi küçük tren betiğimiz | Ücretsiz | Bağımlılık yok | Zorlama daha zayıf; kendi kuyruk aracımıza dönüşme riski |

Öneri: tren ilk artımlarda gerekmez (bkz. §6 aşama 1). Gerektiğinde önce A bir günlük denemeyle sınanır; olmazsa C. Karar owner'dadır ([OPEN_DECISIONS](../decisions/OPEN_DECISIONS.md) O-17).

Tren kuralları (hangi seçenek olursa olsun):

- Tren 3–5 PR ile başlar; hata oranına göre ayarlanır.
- Trenin etkilenen kümesi, içindeki PR'ların birleşimidir. İçlerinden biri tam paketi tetikliyorsa tren tam paketle doğrulanır.
- "Dal güncel olmak zorunda" kuralı **kapalıdır**; seri merge darboğazının ana nedeni budur. Bedeli tren ve merge sonrası katmanla ödenir.
- Tek zorunlu durum kontrolü vardır (`gate`): diğer işlerin sonucunu toplar. Atlanan bir işi yalnız seçim betiği "gereksiz" dediyse yeşil sayar; aksi hâlde kırmızıdır. Böylece yol filtresiyle atlanan bir güvenlik işi sessizce yeşil görünemez.
- `main` kırmızıysa tren durur; geri alma veya ileri düzeltme tek bir sahibe atanır.
- Çalışan ajanlar merge edemez; standart yolda merge koordinatörün, kritik yolda owner'ın işidir (§0.1).

## 4. Gevşetilmeyecek kapılar

| Kapı | Nerede zorunlu |
|---|---|
| Tenant izolasyonu (%100) | Her PR, tren, merge sonrası |
| Yetkilendirme: fixture'ı olmayan rota veya AI aracı CI'ı kırar | Her PR |
| Migration güvenliği | Migration içeren PR ve gecelik |
| Sır taraması | Her PR |
| Lisans taraması | Bağımlılık değişince ve gecelik |
| Tip kontrolü ve modül sınırları | Her PR |
| Test kurcalama denetimi: silinen test, yeni `skip`/`only`, düşürülen eşik, toplu snapshot güncellemesi, kapı dosyası değişikliği insan onayı ister | Her PR |

Her kapı kurulurken iki yönde kanıtlanır: bilerek eklenen ihlalde kırmızı, temiz girdide yeşil. Kapı betiği değişince kontroller yeniden koşar.

**Pahalı paketlerin bütçesi (D-111).** Ürün API harcaması yatırıma kadar ayda en fazla $150'dır. Kural: modelin zekâsını ölçmeyen test sahte modelle koşar; tam setler Haiku ile; Sonnet yalnız küçük doğrulama alt kümelerinde. AI eval'leri PR'da kayıtlı yanıtlarla ücretsiz koşar; canlı küçük set yalnız AI yüzeyi değiştiğinde trende; daha geniş set gecelik değil, istek üzerine. Eval için ayrı API anahtarı ve sağlayıcı tarafında harcama sınırı kullanılır; eval altyapısı koşum ve ay başına harcamayı kaydeder ve sınıra yaklaşınca canlı koşumları durdurur. Playwright PR'da koşmaz veya birkaç dakikalık duman testiyle sınırlıdır.

## 5. Agent swarm ile çalışma

**İlkeler:**

1. **Tek sahiplik.** Görev = bir paket veya açık dosya listesi, kabul kriteri ve dokunulmayacaklar. Aynı dosya ailesinde tek aktif sahip.
2. **Önce sözleşme.** Modüller arası tipler, şemalar, olay ve izin kataloğu küçük bir PR ile önce iner; tüketen taraf sahte uygulamaya karşı yazar. Modül mimarisi (paket başına modül, manifest) swarm'ı mümkün kılan şeydir.
3. **Çakışma mıknatısları kaldırılır.** Elle düzenlenen merkezi kayıt yerine dosya başına keşif; changelog için parça dosyaları; karar başına tek kısa ADR dosyası; migration adlarında zaman damgası; lockfile değiştiren PR tek başına.
4. **Koordinatör.** Görev dağıtır, treni yönetir, kırmızı `main`'i sahiplendirir; kod yazmaz veya çok az yazar. Görev durumu issue ve PR'da yaşar.
5. **Bağımsız inceleme.** İnceleyen ajan yazarın bağlamını görmez, yalnız okuma yetkilidir; doğruluk ve güvenliğe bakar, stile değil.
6. **Kanıt zorunlu.** "Testler geçti" yerine komut ve çıktısı.
7. **Risk sınıfı.** Düşük riskli değişiklik kapılar ve ajan incelemesiyle birleşir; yetki, tenancy, migration, finansal kural ve kapı dosyaları insan onayı ister.

**Nerede hız kazandırır, nerede kazandırmaz:**

| Gerçek hız | Hız yok veya risk |
|---|---|
| Sözleşmesi hazır bağımsız modüller | Çekirdek mimari, paylaşılan çekirdek paketler |
| Test ve fixture yazımı | Yetkilendirme, tenancy, RLS |
| Mekanik dönüşümler | Sıkı bağlı, sıralı değişiklikler |
| Paralel araştırma, inceleme, hata triyajı | Tek kök nedenli büyük hata |
| Arayüz ekranları (tasarım sistemi oturduktan sonra) | Henüz oturmamış şema ve domain modeli |

Sonuç: M1'in ilk işleri (tenancy, yetki, kayıt, runtime sınırı) swarm'a uygun değildir; az sayıda ajanla, dikkatle yapılır. Swarm, bu çekirdek oturduktan sonra modüller çoğalırken (M2 ve sonrası) gerçek hız verir.

**Kalite riskleri ve önlemleri:**

| Risk | Önlem |
|---|---|
| Makul görünen ama yanlış kod | Önce kabul testi; bağımsız inceleme; negatif testler |
| Testi zayıflatarak yeşile ulaşma | Test kurcalama denetimi; kritik akışta testi yazan ile uygulayan ayrı |
| Sessiz kapsam genişlemesi | Görevde izinli yol listesi; dışına çıkan PR uyarı verir |
| Çift veya çakışan iş | Görev sahiplenme (issue ataması); aynı hatayı bulan ikinci ajan düzeltme yazmaz, bildirir |
| Uydurma bağımlılık veya sürüm | Bağımlılık değişikliği kendi commit'inde ayrılır (`chore(deps): …`); ad, tam sürüm, lisans ve yayın tarihi görev kaydına yazılır; lockfile değiştiği için her zaman kritik yol sayılır (owner, 2026-12-22); yeni sürümler için 3 gün bekleme. **Acil güvenlik düzeltmesi** beklemeden alınacaksa her seferinde owner'a sorulur: yalnız yayımlanmış bir uyarıyı kapatan tek paket ve tek sürüm; onay görev kaydına yazılır (owner, 2026-12-29). Kapı bugün istisna tanımaz: önce istisna türünün kurulması gerekir ([ADR-0026](../decisions/adr/0026-auth-trial-result.md)) |

**Önceki projeden bilinçli olarak bırakılanlar:** çok uzun kural dosyası, merkezi karar ve changelog defterlerinin her PR'da güncellenmesi, merkezden numara dağıtımı, seri merge ve "aynı anda en fazla iki PR CI'da" kuralı. Yerlerine: kısa kural dosyası ve yola özel kurallar, kural yerine CI kapısı, karar başına tek ADR dosyası, otomatik changelog, zaman damgalı adlar, hedefli kapı ve tren.

## 6. Aşamalar

| | Aşama 1: çekirdek artımlar, 1–3 ajan | Aşama 2: modül artımları, yaklaşık 10 paralel ajan | Aşama 3: ileride, ikinci bir insan katılırsa |
|---|---|---|---|
| Depo | Kişisel hesap, herkese açık depo (D-113); dal koruması ücretsiz | Aynı veya organizasyon | Organizasyon, CODEOWNERS |
| PR kapısı | Katman 1; hedefleme gölge modda, tam paket koşar | Katman 1, hedefleme açık | Aynı + riskli yollarda zorunlu insan incelemesi |
| Tren | Yok; otomatik merge | Var, 3–5'lik | Paralel kuyruk |
| Merge sonrası | Tam paket | Tam paket | Tam paket + otomatik staging |
| Gecelik | Önbelleksiz tam koşum, denetimler | + tam eval | + mutasyon ve performans testleri |
| Bir sonrakine geçiş sinyali | PR kapısı p90 > 10 dk; aynı anda 4–5'ten fazla hazır PR; tekrarlayan "birlikte kırdı" olayı | İnsan incelemesi darboğaz olur: bu modelde çözüm daha fazla insan değil, risk sınıfını ve kapıları iyileştirmektir | — |

## 7. İzlenecek metrikler

CI'ın gerçekten darboğaz olup olmadığı tahminle değil şu ölçümlerle bilinir: kuyruk süresi (iş oluşturuldu → runner başladı), yeşile ulaşma süresi, hazır → birleşti süresi, elle yeniden koşturma oranı, kararsız test oranı, tren hata oranı, `main`'in kırmızı kaldığı süre, kaçak sayısı, birleşen PR başına maliyet (CI + eval API + ajan token'ı) ve ajanların CI beklerken boş geçirdiği süre.

## 8. Doğrulanamayanlar

- Mergify'ın kişisel hesaptaki özel depoda çalışması; ajan commit'lerinin katkıcı sayımına etkisi.
- Enterprise Cloud'un az koltukla satın alma koşulları; GitHub Pro'nun güncel fiyatı.
- Bütün süre hedefleri ve tren boyutu: ölçüm yok.
