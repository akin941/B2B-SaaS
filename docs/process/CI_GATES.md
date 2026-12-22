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

Yalnız `main` hedefli PR'larda karar verir. Fark kritik yola dokunuyorsa (`scripts/ci/critical-paths.txt`) PR'da tam olarak `owner-approved` etiketi yoksa kırmızıdır. Etiketi yalnız depo sahibi koyar. Sınıflandırma hem PR'ın hem hedef dalın listesi ve betikleriyle yapılır; bir değişiklik listeyi düzenleyerek kendini muaf tutamaz. Diğer koşumlarda iş `promotion-guard (not applicable)` adıyla geçer; `next` için engel oluşturmaz ve zorunlu kontrolü karşılayamaz.

## Yerelde çalıştırma

```sh
pnpm gate                          # tüm adımlar
bash scripts/ci/gate.sh lint format   # seçili adımlar
```

CI aynı betiği kullanır. Betik Turborepo'yu her zaman zorlar (`TURBO_FORCE=true`) ve CI önbellek saklamaz; başka bir commit'in sonucu kanıt sayılmaz.

pnpm yalnız Corepack ile, `packageManager` alanındaki sürümden etkinleştirilir (Node 26 Corepack içermez; CI sabit sürümünü kurar ve doğrular). Kendini pnpm 12'ye yükselten bir pnpm 10, Turborepo'nun çalıştıramadığı bir taslak dosya bırakır (`Exec format error`).

## Dürüst sınırlar

- `promotion-guard` yanlışlıkla terfiyi engeller; owner'ın hesabını kullanan birinin kasıtlı aşmasını engelleyemez.
- `pull_request` iş akışı PR'daki sürümüyle koşar: iş akışını veya kapı betiklerini değiştiren bir PR kapının davranışını da değiştirebilir. Bu yollar kritiktir ve ayrı kritik incelemeden geçer.
- `owner-approved` etiketi sonradan gelen commit'lerde kendiliğinden kalkmaz.
- Eski bir koşumu yeniden çalıştırmak (re-run) o koşumun anındaki etiketleri kullanır.
