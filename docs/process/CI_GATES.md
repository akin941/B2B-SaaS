# CI Kapıları

İş akışı: `.github/workflows/ci.yml`. Her `pull_request` (hedef `next` veya `main`) ve her `push` için koşar.

## Branch protection'ın isteyeceği durum kontrolleri

| Dal | Zorunlu kontrol adı |
|---|---|
| `next` | `gate` |
| `main` | `gate`, `promotion-guard` |

Adlar sözleşmedir; değiştirmek koruma ayarını da değiştirmeyi gerektirir. Kontrolün kaynağı olarak GitHub Actions seçilmelidir.

## `gate`

`typecheck`, `lint` (ESLint ve Prettier), `boundaries`, `test`, `ci-selftest` (CI betiklerinin kendi testleri) işlerinin sonucunu toplar. Yalnız hepsi `success` ise yeşildir; `skipped`, `cancelled`, `failure` ve eksik sonuç kırmızıdır. Yeni bir iş `gate.needs` listesine girmezse yapı testi kırılır.

`push` koşumlarında bu iş `gate (push)` adıyla görünür: birleşme sonucunu değil dalı sınadığı için PR'ın `gate` kontrolünün yerine geçmemelidir.

## `promotion-guard`

Yalnız `main` hedefli PR'larda karar verir. Kritik yola (`scripts/ci/critical-paths.txt`) dokunmayan fark geçer.

**Onay nasıl verilir:** depo sahibi `owner-approved` etiketini **son commit'ten sonra** ekler. Kritik bir değişiklik yalnız bu etiketleme olayının başlattığı koşumda yeşil olur. Sonraki her olay (yeni commit, yeniden açma, etiket kaldırma, başka bir etiket ekleme) kontrolü yeniden kırmızıya çevirir; etiket kaldırılıp yeniden eklenmelidir. Betik ayrıca GitHub API'sinden etiketin hâlâ PR'da olduğunu ve PR'ın son commit'inin değerlendirilen commit olduğunu doğrular (eski bir koşumun yeniden çalıştırılması geçmez); API hatasında kırmızıdır.

**Neye bakılır:** PR'ın kendi farkı (`base...head`) ile birleşmenin hedef dalda değiştireceği dosyaların birleşimi.

**Hangi kurallarla:** hem PR'ın hem hedef dalın listesi ve betikleriyle; ikisi de geçmelidir. Hedef dalda kapı dosyalarından biri yoksa (ilk terfi dahil) onay şarttır.

`main` dışındaki PR'larda iş `promotion-guard (not applicable)` adıyla görünür, engel oluşturmaz ve kritik yolları iş özetine (job summary) yazar. `push` koşumlarında bir şey yapmaz.

## Yerelde çalıştırma

```sh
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
