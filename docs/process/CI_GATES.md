# CI Kapıları

İş akışı: `.github/workflows/ci.yml`. Her `pull_request` (hedef `next` veya `main`) ve her `push` için koşar.

## Branch protection'ın isteyeceği durum kontrolleri

| Dal | Zorunlu kontrol adı |
|---|---|
| `next` | `gate` |
| `main` | `gate`, `promotion-guard` |

Adlar sözleşmedir; değiştirmek koruma ayarını da değiştirmeyi gerektirir. Kontrolün kaynağı olarak GitHub Actions seçilmelidir.

## `gate`

`typecheck`, `lint` (ESLint ve Prettier), `boundaries`, `test`, `ci-selftest` (CI betiklerinin kendi testleri), `secret-scan` ve `supply-chain` (bağımlılık politikası ve SBOM) işlerinin sonucunu toplar. Yalnız hepsi `success` ise yeşildir; `skipped`, `cancelled`, `failure` ve eksik sonuç kırmızıdır. Yeni bir iş `gate.needs` listesine girmezse yapı testi kırılır.

`push` koşumlarında bu iş `gate (push)` adıyla görünür: birleşme sonucunu değil dalı sınadığı için PR'ın `gate` kontrolünün yerine geçmemelidir.

## `promotion-guard`

Yalnız `main` hedefli PR'larda karar verir. Kritik yola (`scripts/ci/critical-paths.txt`) dokunmayan fark geçer.

**Onay nasıl verilir:** depo sahibi `owner-approved` etiketini **son commit'ten sonra** ekler. Kritik bir değişiklik yalnız bu etiketleme olayının başlattığı koşumda yeşil olur. Sonraki her olay (yeni commit, yeniden açma, etiket kaldırma, başka bir etiket ekleme) kontrolü yeniden kırmızıya çevirir; etiket kaldırılıp yeniden eklenmelidir. Betik ayrıca GitHub API'sinden etiketin hâlâ PR'da olduğunu ve PR'ın son commit'inin değerlendirilen commit olduğunu doğrular (eski bir koşumun yeniden çalıştırılması geçmez); API hatasında kırmızıdır.

**Neye bakılır:** PR'ın kendi farkı (`base...head`) ile birleşmenin hedef dalda değiştireceği dosyaların birleşimi.

**Hangi kurallarla:** hem PR'ın hem hedef dalın listesi ve betikleriyle; ikisi de geçmelidir. Hedef dalda kapı dosyalarından biri yoksa (ilk terfi dahil) onay şarttır.

`main` dışındaki PR'larda iş `promotion-guard (not applicable)` adıyla görünür, engel oluşturmaz ve kritik yolları iş özetine (job summary) yazar (`report-critical.sh`; varsa hedef daldaki kopyası koşar). Sınıflandırma hem PR'ın hem hedef commit'in listesiyle yapılır; sınıflandırılamayan değişiklik kritik sayılır. `push` koşumlarında bir şey yapmaz.

## Sır taraması (`secret-scan`)

`scripts/ci/secret-scan.ts`; motor sabit sürümlü `gitleaks` (MIT, `scripts/ci/gitleaks.ts`). Sürüm arşivi her kullanımdan önce SHA-256 ile doğrulanır; arşiv yoksa veya özet tutmuyorsa kırmızıdır. Tarama ağa çıkmaz; indirme yalnız `pnpm gitleaks:install` ile olur (token gerekmez).

- **Ne okunur:** izlenen dosyalar (index ve çalışma ağacı) ve aralıktaki her commit'in eklediği veya değiştirdiği dosyalar, dosya adları ve commit mesajı. Eklenip sonra silinen sır da bulgudur. İçerik git'ten doğrudan okunur: `.gitattributes`, `.gitleaksignore`, `.gitleaks.toml`, `gitleaks:allow` yorumu ve gitleaks'in dosya adı istisnaları bir şeyi gizleyemez.
- **Aralık** (`git-range.ts`): PR'da `base..head`; `next`/`main` push'unda bütün geçmiş (squash commit mesajı dahil); diğer dallarda ve yerelde `next` ile ortak atadan itibaren; o da yoksa bütün geçmiş. Sığ (shallow) klon veya bilinmeyen ref hatadır.
- **Kurallar:** `secret-rules.toml` (depo kuralları; her birinin testte pozitif örneği vardır) ve ayrıca gitleaks'in varsayılan kuralları. `.env*` (`.env.example` dışında) ve `.secrets/` altındaki dosyalar da bulgudur.
- **Çıktı** değeri hiçbir zaman yazmaz: dosya, satır, commit, kural.
- **Sınırlar:** sıkıştırılmış veya şifrelenmiş içerik açılmaz. Öneksiz belirteçler (ör. Cloudflare, Hetzner) yalnız yanlarındaki addan tanınır. Commit'e girmiş her sır iptal edilip yenilenmelidir; sonradan silmek yetmez.

**İstisna eklemek** (yalnız yanlış alarm için): `node scripts/ci/secret-scan.ts --hashes` çıktısındaki özetle `scripts/ci/secret-allowlist.txt` dosyasına `<yol> <kural> <sha256> <gerekçe>` satırı eklenir (commit mesajı için yol `commit-message`). Yalnız yol veya yalnız kural istisnası yoktur; izlenen dosyalarda ve geçmişte hiçbir bulguya uymayan satır kırmızıdır. `forbidden-file` bulgusunun istisnası yoktur.

## Bağımlılık politikası (`dependency-policy`)

`scripts/ci/dependency-policy.ts`:

- **Ortam:** ayarları ezen `pnpm_config_*` / `npm_config_*` değişkeni varsa kırmızı (`gate.sh` bunu her adımdan önce de denetler).
- **pnpm ayarları** (dosyada ve etkin yapılandırmada): `minimumReleaseAge` ≥ 4320 ve strict, `saveExact`, `strictDepBuilds`, `blockExoticSubdeps: true`, `trustPolicy: no-downgrade`, `verifyDepsBeforeRun: error` (`pnpm run` kendiliğinden kurup lockfile'ı düzeltemez); atlatma anahtarları (`minimumReleaseAgeExclude`, `trustPolicyExclude`, `auditConfig`, başka registry, `.pnpmfile.*` vb.) yasak; `allowBuilds` girdisi gerekçe yorumu ister.
- **Belirteçler:** dış bağımlılık tam sürüm, workspace bağımlılığı `workspace:*`.
- **Lockfile:** manifestlerle uyumlu; her paket npm registry'den ve sha512 özetli.
- **Lisans:** `license-allowlist.json`. Listede olmayan veya bilinmeyen lisans kırmızı. İstisna paket adı, tam sürüm, lisans ve gerekçe ister; MPL yalnız `devOnly` (gönderilmeyen geliştirme aracı) olabilir ve üretim bağımlılığı çıkarsa kırmızıdır. Yalnız o platformda kurulu paketler denetlenir.
- **Bilinen açıklar:** `pnpm audit`, `high` ve `critical` kırmızı. Manifest, lockfile, `.npmrc` veya istisna dosyası değiştiyse (ve aralık bütün geçmişse) koşar; koşmadığında çıktıda `audit NOT RUN` yazar. Registry'ye ulaşılamazsa kırmızıdır. Gecelik koşum H-05'te eklenecek. İstisna: `audit-exceptions.txt` içinde `<GHSA> <YYYY-AA-GG> <gerekçe>`; süresi geçen satır kırmızıdır.
- **Rapor:** bağımlılık değiştiren commit'leri listeler, `chore(deps)` olmayanları işaretler (engellemez).

## SBOM

`pnpm sbom:generate` CycloneDX dosyasını `dist/sbom/ai-business-os.cdx.json` olarak yazar; boş, okunamayan veya `apps/*` üretim bağımlılıklarından biri eksik dosya kırmızıdır. CI `sbom` adlı artifact olarak yükler. İmzalı imaj SBOM'u H-12'dedir.

## İstisnaları kim onaylar

Kurallar, izin listeleri, istisna dosyaları ve kapı betikleri `scripts/ci/**` altındadır, yani kritik yoldur: değişiklik ayrı güvenlik incelemesi ister ve `main`'e yalnız depo sahibinin `owner-approved` etiketiyle geçer. PR'da kapılar **PR'ın kendi** betik ve kural dosyalarıyla koşar: bir PR kendi kapısını değiştirebilir; kapı dosyalarının kritik yol olmasının nedeni budur.

## Kurtarma

Bir koruyucu betiğin adı değiştirilirse veya bozuk bir koruyucu `main`'e ulaşırsa onay yolu kilitlenir. Bu durumda yalnız depo sahibi, branch protection ayarından zorunlu kontrolü geçici olarak kaldırabilir ve işin hemen ardından geri koymalıdır. Yeniden adlandırma iki terfide yapılır: önce yenisi eklenir, sonra eskisi kaldırılır.

## Yerelde çalıştırma

```sh
pnpm install --frozen-lockfile     # önce: pnpm run kendiliğinden kurmaz
pnpm gate                          # tüm adımlar
bash scripts/ci/gate.sh lint format   # seçili adımlar
```

CI aynı betiği kullanır. Betik Turborepo'yu her zaman zorlar (`TURBO_FORCE=true`) ve CI önbellek saklamaz; başka bir commit'in sonucu kanıt sayılmaz.

pnpm yalnız Corepack ile, `packageManager` alanındaki sürümden etkinleştirilir (Node 26 Corepack içermez; CI sabit sürümünü kurar ve doğrular). Kendini pnpm 12'ye yükselten bir pnpm 10, Turborepo'nun çalıştıramadığı bir taslak dosya bırakır (`Exec format error`).

## Branch protection için gereken ayarlar

Bunlar olmadan kontroller yalnız tavsiyedir:

- `next` ve `main` için PR zorunlu; yöneticiler dahil hiç kimse için atlama (bypass) yok.
- Force-push ve dal silme kapalı.
- `main` için `gate` ve `promotion-guard`, `next` için `gate` zorunlu; her kontrolün kaynağı GitHub Actions.

## Kalan riskler (dürüst sınırlar)

- `pull_request` iş akışı PR'daki sürümüyle koşar. `ci.yml`'yi değiştiren bir PR `promotion-guard`'ı (hedef dal kopyasının çağrılması dahil) ve `gate`'i boşaltabilir; bunu yalnız inceleme yakalar.
- Fork PR'ları kendi iş akışı kopyalarını salt okunur token ile çalıştırır: fork PR'ındaki yeşil `gate` hiçbir zaman birleştirme gerekçesi olamaz; fork PR'ları otomatik birleştirilmez.
- Hedefi değiştirilen PR (`main` → `next`) eski hedefe göre hesaplanmış `gate` sonucunu korur.
- Tek hesap sınırı: hesabı kullanan herkes etiketi ekleyebilir, branch protection'ı değiştirebilir veya kontrol sonucu yazabilir. İkinci bir kimlik veya GitHub App bu kuralları teknik zorlamaya çevirir. `promotion-guard` yanlışlıkla terfiyi engeller, kasıtlı aşmayı engelleyemez.
