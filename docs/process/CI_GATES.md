# CI Kapıları

İş akışı: `.github/workflows/ci.yml`. Yalnız `pull_request` (hedef `next` veya `main`) için koşar; `push`'ta koşan iş akışları ayrıdır ([Hangi olay ne koşar](#hangi-olay-ne-koşar)). Yalnız eskiyen PR koşumları iptal edilir.

## Hangi olay ne koşar

Her commit, sayıldığı yerde **bir kez** tam koşar: birleşmeden önce PR koşumunda, birleştikten sonra merge sonrası koşumda.

| Olay | İş akışı | İşler |
|---|---|---|
| `pull_request` (hedef `next` veya `main`) | `ci.yml` | `typecheck`, `lint`, `boundaries`, `test`, `ci-selftest` (2), `secret-scan`, `supply-chain`, `test-tamper`, `db-tests` (4), `db-leak` (5), `db-check`, `browser`, `select-targets`, `selection-record`, `gate`, `promotion-guard` |
| görev dalına `push` (`next` ve `main` dışındaki her dal) | `branch-push.yml` | yalnız `secret-scan (branch push)` |
| `next` veya `main`'e `push` | `post-merge.yml` | `static`, `tests`, `db-tests` (4), `db-leak` (5), `db-check`, `browser`, `secret-scan`, `supply-chain`, `test-tamper`, `job-times` |
| gecelik | `nightly.yml` | `static`, `db-tests` (4), `db-leak` (5), `db-check`, `stability`, `supply-chain`, `secret-history`, `job-times` |

- **Neden:** açık PR'ı olan bir dala her push aynı commit'i iki kez tam koşturuyordu (`push` ve `pull_request`); koşumlar aynı koşucu sınırı için yarışıyor, işler 4 dakikaya kadar bekliyordu. `next`'e push da `ci.yml` ile `post-merge.yml`'yi birlikte başlatıyordu.
- **Görev dalında yalnız sır taraması:** depo herkese açıktır; sızan değer PR açılınca değil **push anında** yayımlanmıştır. Tarama aralığı eskisiyle aynıdır (`next` ile ortak atadan itibaren; force-push'un değiştirdiği commit'ler `github.event.before` klonda varsa onunla). İş adı bilerek farklıdır ve hiçbir koşu `gate` adını taşımaz; kendi eşzamanlılık grubu vardır, PR koşumunu iptal edemez ve yerine geçemez.
- **PR'ı olmayan dal ne almaz:** tip, lint, format, sınır, testler, veritabanı işleri, `test-tamper`, bağımlılık politikası ve SBOM koşmaz. Geri bildirim için (taslak da olsa) PR açılır ya da yerelde `pnpm gate` koşulur. `next` ve `main` dışında bir dala açılan PR da `ci.yml`'yi başlatmaz.
- **Merge sonrası:** eskiden `next`/`main` push'unda yalnız `ci.yml`'nin yaptığı üç denetim (bütün geçmişin sır taraması, push aralığının `test-tamper`'ı, bağımlılık politikası ve SBOM) `post-merge.yml`'dedir; geri kalanı orada zaten koşuyordu. `ci.yml`'nin `push` koşumundaki `select-targets` ve `selection-record` kayıtları (PR olmadığı için bir şey seçmiyorlardı) artık üretilmez. Yapı testi, `gate.needs` içindeki her denetimin (gölge `select-targets` dışında) `post-merge.yml`'de de koştuğunu zorlar.

**Ölçülen süreler (H-16, PR #23'ün ilk koşumu, 2026-12-23; tek koşum):**

| Koşum | Süre | En uzun kuyruk beklemesi |
|---|---|---|
| PR koşumu (`ci.yml`, 21 iş) | 7 dk 57 s (en uzun iş 328 s) | yaklaşık 3 dk |
| dal push'u (`branch-push.yml`) | 38 s | yok |

İlk koşum hızlanmayı göstermedi: aynı anda `next`'e yapılan bir birleşme eski düzenle iki tam koşum daha başlatmıştı. Araya başka koşum girmeyen ikinci PR koşumu **6 dk 8 s** sürdü (en uzun iş 349 s, kuyruk yok); yeni düzenin ilk birleşme sonrası koşumu 7 dk 20 s.

## Branch protection'ın isteyeceği durum kontrolleri

| Dal | Zorunlu kontrol adı |
|---|---|
| `next` | `gate` |
| `main` | `gate`, `promotion-guard` |

Adlar sözleşmedir; değiştirmek koruma ayarını da değiştirmeyi gerektirir. Kontrolün kaynağı olarak GitHub Actions seçilmelidir.

## `gate`

`typecheck`, `lint` (ESLint ve Prettier), `boundaries`, `test` (paketlerin testleri), `ci-selftest` (kök öz testleri, iki parça; [Testlerin işlere dağılımı](#testlerin-işlere-dağılımı)), `test-tamper`, `secret-scan`, `supply-chain` (bağımlılık politikası ve SBOM), `db-tests` ve `db-leak` (her parçaları) ile `db-check` (veritabanı testleri, sızıntı kapısı ve migration denetimi; [Veritabanı işleri](#veritabanı-işleri)), `browser` ([Tarayıcı işi](#tarayıcı-işi)) ve `select-targets` (gölge hedef seçimi) işlerinin sonucunu toplar. Yalnız hepsi `success` ise yeşildir; `skipped`, `cancelled`, `failure` ve eksik sonuç kırmızıdır. Yeni bir iş `gate.needs` listesine girmezse yapı testi kırılır. Matrix işi (`ci-selftest`, `db-tests`, `db-leak`) `needs` içinde tek addır: parçalarından biri `failure` veya `cancelled` olursa işin sonucu da o olur; matrix'ten eksilen parçayı yapı testi yakalar.

**Zorunlu kontrol yalnız `gate`'tir** (`main`'de ayrıca `promotion-guard`). İş ve parça adları (`db-leak (mutation-1)` …) zorunlu kontrol yapılmaz: parça sayısı değişir.

`ci.yml`'nin `push` tetikleyicisi yoktur ve yapı testi eklenmesini reddeder. İşin adındaki `gate (push)` kolu yedektir: bir `push` koşumu dalı sınar, birleşme sonucunu değil, ve PR'ın `gate` kontrolünün yerine geçmemelidir.

## Tarayıcı işi

| İş | Koşan | Dosyalar | Sınır |
|---|---|---|---|
| `browser` | `scripts/ci/db-integration.sh --no-gate test:browser` | `apps/web/e2e/` altındaki `*.spec.ts` (Playwright) | 15 dk |

`pnpm test:browser` (`scripts/dev/browser-tests.ts`) Compose veritabanını migrate edip sentetik fixture ile doldurur, API'yi ve derlenmiş web uygulamasını loopback'te başlatır ve paketi koşar. Tarayıcı **kurulu olandır**: yolu `AIBOS_BROWSER_PATH`'tedir (GitHub koşucusunda `/usr/bin/google-chrome`), indirme adımı ve yeni action yoktur; yol ve sürüm iş günlüğüne yazılır. Depo ve dolayısıyla iş günlüğü herkese açıktır: trace, video ve otomatik ekran görüntüsü kapalıdır; hata anındaki tek görüntü parola alanı boşaltılarak alınır ve yüklenmez. Ekran görüntüsünü boşaltmak tek başına yetmez, çünkü Playwright başarısız bir doğrulamada öğeyi öznitelikleriyle yazar: uygulama parolayı `value` özniteliğine yazmaz (alan React'e bağlı değildir; `keyboard.spec.ts` bunu denetler), testler parolayı `fill` ile değil klavyeden girer ve alan gerçek parola tutarken üzerinde doğrulama yapmaz. Playwright'ın `error-context.md` dosyasına giren erişilebilirlik görüntüleri parola alanının metnini işaretlemeden bağımsız olarak içerir: sayfa görüntüsü `PLAYWRIGHT_NO_COPY_PROMPT` ile kapalıdır, başarısız doğrulamanın hataya eklediği görüntü (`errorContext`) `e2e/support.ts`'te silinir. Paketin kendi denetimleri (yatay kaydırma, adsız kontrol, Tab ile erişilemeyen kontrol, yabancı adrese istek, sayfa hatası) `apps/web/e2e/checks.spec.ts`'te bilerek bozulmuş girdiyle kırmızı gösterilir.

**Paketin içi boşaltılamasın diye:** listelenen her test koşmazsa koşum kırmızıdır (`e2e/all-ran.ts`); `test:browser` script'inin metni dağılım testinde sabittir; `playwright.config.*`, `scripts/dev/browser-*` ve `e2e/` yardımcılarındaki değişiklik `test-tamper`'da `gate-file` bulgusudur; `apps/web/e2e/**` kritik yoldur.

## Testlerin işlere dağılımı

Bir PR koşumunda **her test dosyası tam bir işte** koşar ve her PR hepsini koşar.

| İş | Komut | Dosyalar |
|---|---|---|
| `test` | `gate.sh test-packages` → `pnpm test:packages` (`turbo run test`) | her workspace paketinin birim testleri |
| `ci-selftest (scans)` | `suite-shards.ts selftest scans` | `pnpm test:root`'un `suite-shards.ts`'te adı yazılı ağır dosyaları: `dependency-policy`, `promotion-guard`, `secret-scan`, `test-tamper` |
| `ci-selftest (gates)` | `suite-shards.ts selftest gates` | `pnpm test:root`'un **geri kalan her dosyası** (yeni dosya buraya kendiliğinden düşer) |
| `db-tests (db-package)` | `suite-shards.ts db-tests db-package` | `test:db` zincirinin `@aibos/db` komutu |
| `db-tests (scripts)` | `suite-shards.ts db-tests scripts` | zincirin `scripts/` komutu |
| `db-tests (poc)` | `suite-shards.ts db-tests poc` | zincirin `poc/` komutu |
| `db-tests (other-suites)` | `suite-shards.ts db-tests other-suites` | `test:db` zincirinin **geri kalan her komutu** (yeni paket buraya düşer) |
| `db-leak (…)` | `leak-shards.ts <parça>` | `packages/testing/test/leak-gate/` ([parçalar](#sızıntı-kapısının-parçaları)) |

- Yereldeki `pnpm test` ve `pnpm gate` değişmez: `test` = `test:packages` + `//#test:root` (test zorlar).
- Kök betikler (`test:root`, `test:db`) tek tanım olmayı sürdürür; `suite-shards.ts` listeyi onlardan okur. Koşmadan önce parçaların birleşimini parçalanmamış kümeyle karşılaştırır: eksik, tekrarlı, silinmiş ama hâlâ adı yazılı dosya veya komut ve boş parça kırmızıdır (çıkış 2); bilinmeyen parça adı da. Birleşim kanıtı `leak-shards.ts` ile ortaktır (`scripts/ci/shards.ts`).
- `scripts/ci/__tests__/test-distribution.test.ts`, iş akışı dosyalarındaki komutlardan hareketle Vitest'e her işin dosyalarını listeletir: hiçbir işin koşmadığı ya da iki işin koştuğu dosya kırmızıdır. `leak-gate/` altındaki veritabanı istemeyen bir testi hem `test` hem `db-leak` koşar: parça listesine yazılmamışsa `leak-shards` denetimi, yazılmışsa bu test kırmızıdır. Yeri `packages/testing/test/`'tir (mutation dağıtım kodu `shard.ts` de oradadır: sızıntı kapısının dışından içine import yasaktır).
- **Bölmeyi koruyan denetimler, koruduğu parçaların dışında da durur** (`scripts/ci/gate-contract.ts`): her `ci-selftest` parçası, `ci.yml`'deki `ci-selftest` işi beklenenden (matrix = parça adları, komut ve adımlar) farklıysa test koşmadan kırmızıdır; `gate`'in birleştiricisi (`aggregate-gate.ts`) aynı denetimi yapar (iş silinse ya da adımı boşaltılsa bile) ve zorunlu işlerin kapalı listesini tutar: listedeki bir iş `needs`'te yoksa veya `needs`'te listede olmayan bir iş varsa kırmızıdır. İşe ya da listeye dokunan değişiklik `gate-contract.ts`'i de değiştirir. **Açık kalan:** `gate` işinin kendisini ya da iş akışının geneline etki eden çalıştırma ayarlarını (`defaults`, `run-name` gibi) değiştiren her `ci.yml` düzenlemesi; `ci.yml`'yi ve birleştiriciyi (veya `gate-contract.ts`'i) birlikte değiştiren düzenleme. Denetim metin karşılaştırmasıdır, bilerek kurulmuş bir aldatmayı durdurmaz. Bunların hepsi kapı dosyasıdır ve kritik inceleme ile terfide owner onayı ister.
- `selection-record` kök testlerin sonucunu `ci-selftest` işinden alır.
- Merge sonrası `tests` işi ve gecelik `stability` paketleri ve kök testleri `run-tests.ts` ile parçasız koşar. Gecelik `stability` her şeyi bilerek üç kez tekrarlar; "tam bir kez" kuralı orada yanındaki işler için geçerlidir.

## Katmanlar

| Katman | İş akışı | Ne zaman | Ne koşar |
|---|---|---|---|
| PR kapısı | `ci.yml` | her PR | tam paket (`gate`), ayrıca gölge `select-targets` |
| Dal push'u | `branch-push.yml` | `next` ve `main` dışındaki her dala push; iptal edilmez | `secret-scan` |
| Merge sonrası | `post-merge.yml` | `next` ve `main`'e push; yeni push eskisini iptal etmez | `static` (tip, lint, format, sınır, `build`), `tests` (birim ve CI öz testleri), `db-tests`, `db-leak`, `db-check`, `browser` (PR kapısıyla aynı işler), `secret-scan` (bütün geçmiş), `supply-chain` (politika ve SBOM), `test-tamper` (push aralığı), `job-times` |
| Gecelik | `nightly.yml` | her gün 02:17 UTC ve elle (`workflow_dispatch`) | `static`; `db-tests`, `db-leak`, `db-check`; `stability` (birim ve veritabanı paketleri önbelleksiz **üç kez**, ardından tarayıcı paketi bir kez); `supply-chain` (lisans taraması ve `pnpm audit`); `secret-history` (izlenen dosyalar ve bütün geçmiş); `job-times` |

Dal push'u, merge sonrası ve gecelik katmanlar zorunlu kontrol değildir. Hiçbiri yazma izni almaz, issue açmaz, bir şey değiştirmez; başarısız koşum kırmızıdır ve nedeni iş özetindedir. **Zamanlanmış koşum yalnız iş akışı dosyası deponun varsayılan dalındayken başlar**; varsayılan dal değişmeden ve dosya oraya ulaşmadan gecelik koşum yoktur. `schedule` yalnız varsayılan dalın son hâlini sınar; `next` merge sonrası katmanla sınanır. Gecelik sır taraması da yalnız bu dalın geçmişini okur.

**Komutlar.** `build` şimdilik hiçbir pakette tanımlı olmadığı için boş geçer. Veritabanı işleri yalnız `db-integration.sh` koşar; neyin çalıştığının tek tanımı `gate.sh`'nin `db` adımı ve onun üç parçasıdır (`test:db`, `test:leak`, `db:check`). Gecelik `stability` aynı iki veritabanı betiğini parçalamadan üç kez tekrarlar. **Kararsız test:** `pnpm test:unstable` (`scripts/ci/run-tests.ts`) paketleri üç kez koşar; koşumlar arasında sonucu değişen test listelenir ve iş kırmızıdır. Adı her koşumda değişen (rastgele ad taşıyan) ve hep geçen testler kararsız sayılmaz, sayıları loga yazılır; herhangi bir koşumda kırılıp diğerlerinde görünmeyen test kararsızdır. Otomatik yeniden deneme hiçbir katmanda yoktur.

**Önbellek.** CI bugün önbellek saklamaz. Eklenirse yalnız `post-merge.yml` yazabilir; PR işleri yalnız okur (yapı testi `actions/cache` ve `actions/cache/save` kullanımını başka iş akışında reddeder).

**Süreler.** Her koşum, işlerin runner bekleme ve çalışma sürelerini iş özetine yazar (`scripts/ci/job-times.ts`; `ci.yml`'de `gate` işinde, diğerlerinde `job-times` işinde). Yalnız kayıttır: API yanıt vermezse bunu yazar, koşumu kırmaz. İlk üç artımın hız raporu bunlardan derlenir.

## Gölge hedef seçimi (`select-targets`)

`scripts/ci/select-targets.ts`, değişikliğin **hedefli bir koşumda hangi paketleri** sınayacağını hesaplar ve iş özetine ve `selection` artifact'ine yazar. **Gölgedir: PR kapısı tam paketi koşmaya devam eder, hiçbir iş sonucu okumaz ve onun tavsiyesiyle atlanamaz** (yapı testi bunu zorlar). İş yalnız betiğin kendisi hata verirse kırmızıdır.

- Ortak atada hiç workspace paketi yoksa (monorepo öncesinden ilk terfi: `next` → `main`) sonuç `full`'dur ve `base-without-packages` yazılır; paketsiz bir **head**, iki taraftan birinde okunamayan ya da bozuk bir paket listesi ve bilinmeyen ref hata olmaya devam eder.
- Seçilen paketler: değişen paketler ve onlara doğrudan ya da dolaylı bağımlı olanlar (`devDependencies` dahil). Yeniden adlandırmanın iki tarafı da değişmiş sayılır.
- `alwaysRun`: sızıntı kapısı (`packages/testing`, `packages/db`, `*.db.test.ts`), yetki testleri (`packages/authz`), migration denetimi ve **kök testler** (`//#test:root`, `scripts/**`; hiçbir pakete ait olmadıkları için paket seçimi onları adlandıramaz). Her iki modda listededir; daraltılamaz.
- Tam paketi zorlayan kurallar (`scripts/ci/full-suite-rules.ts`): `toolchain`, `ci`, `database`, `security-core`, `shared-core`, `registry` (modül manifesti ve modül girişi, aşağıya bakın), `critical-path` (`critical-paths.txt`), `package-graph` (eklenen veya silinen paket, değişen bağımlılık bloğu, değişen workspace kalıpları), `symlink` (farktaki her sembolik bağ), `submodule` (her gitlink değişikliği; `.gitmodules` `ignore` ayarı gizleyemez), `unknown` (hiçbir pakete ait olmayan, `docs/**` veya `*.md` de olmayan dosya) ve `label` (`ci:full` etiketi). PR olmayan koşumda `no-pull-request` yazılır.
- Fail-closed: boş fark, okunamayan ref, sığ klon, bozuk paket listesi veya betik hatası sıfırdan farklı çıkış kodudur.
- Yerelde: `node scripts/ci/select-targets.ts --base <ref> --head <ref> [--label ci:full]`.

**Kaçak (escape) okuma.** Merge sonrası `tests` ve gecelik `stability` işleri kırmızı olunca `scripts/ci/measure-escape.ts`, kırılan test dosyalarından **seçimde olmayanları** iş özetine yazar. Bir kaçak, bir kuralın ya da bağımlılık grafiğinin hatasıdır ve düzeltilmeden kapanmaz. Merge sonrasında seçim o push'un farkından (`github.event.before..sha`), gecelik koşumda son commit'ten (`HEAD~1..HEAD`) hesaplanır: gecelikte daha eski bir değişikliğin bozduğu test de kaçak görünebilir; o PR'ın `selection` artifact'iyle karşılaştırın. Veritabanı testleri her zaman koşan pakettedir, kaçak sayılmaz.

**Kaydın toplanması (`selection-record`).** `ci.yml`'deki bu iş **her** PR koşumunda (iptal edilenler hariç) küçük bir JSON kaydını `selection-record` artifact'ine ve iş özetine yazar: `mode` (`full`, `targeted`; hesaplanamadıysa veya PR değilse `unknown`), tetiklenen kurallar, seçilen paketler, başarısız işler, başarısız paketler ve `escape`: `yes` (hedefli koşum, kırılanı koşmazdı), `no`, `not-measurable` (söylenemiyor: typecheck, lint veya sınır denetimi kırmızı, iş atlanmış ya da `test` başarısız paket adlandıramadan kırılmış). `test` işinin başarısız paketleri `turbo --summarize` özetinden gelir (sonuç yazmadan çöken paket dahil). İş `gate.needs` içinde değildir ve hiçbir iş ona bağlı değildir: hiçbir sonuç bu kayda dayanmaz. Sayımı sonraki bir görev yapar.

**Ölçülemeyen koşum.** `measure-escape`, hiçbir başarısız test bırakmadan kırılan bir paketi veya paketi `not measurable` olarak yazar ve sayar; bu koşum "kaçak yok" sayılmaz. Orada yalnız test başarısızlıkları ölçülür: typecheck, lint, format, sınır ve `build` hataları, veritabanı işleri ve migration denetimi ölçülmez.

**Hedeflemenin açılma koşulu:** seçimi gölgeden bağlayıcıya çevirmek **ayrı, kritik yoldaki bir değişikliktir ve owner'ın açık onayını** ister; yalnız şunların **tümü** sağlanınca önerilir:

- inceleme bulguları giderilmiş;
- modül manifesti adlandırma kuralı yürürlükte;
- kök testler her zaman koşuyor;
- üzerinde anlaşılmış bir örneklem: `targeted` çıkacak **en az 50 değişiklik**, **sıfır kaçak ve sıfır ölçülemeyen kırmızı koşum**, PR başına tam paket koşumuna karşı kaydedilmiş;
- tam paket merge sonrasında ve gecelik koşmaya devam ediyor ve **kırmızı bir merge sonrası koşum terfiyi durdurur**.

Açıldığında da sızıntı, yetki, migration denetimi, kök testler ve yukarıdaki "her zaman tam" kuralları daraltılmaz.

**Modül manifesti adlandırması.** Bir modülün manifesti `modules/<ad>/src/manifest.ts` dosyasıdır. Bu dosyaya, paketin girişine (`modules/*/src/index.ts`, manifesti dışa verir) ve `modules/` altında adında `manifest` geçen her dosya veya klasöre dokunan değişiklik tam pakettir.

**Gölge seçimin bilinen sınırları.** Bir PR kendi kapılarını düzenleyebilir. Bağımlılık grafiği çalışma zamanı bağlarını göremez (başka paketin dosyalarını okuyan test). Merge train olmadığı için PR farkına dayanan seçim, tabandaki daha yeni commit'lerle etkileşimi kaçırır. Gecelik koşum yalnız varsayılan dalı sınar ve ancak iş akışı dosyası o dalda olunca başlar; GitHub etkin olmayan açık depolarda zamanlanmış koşumları durdurabilir.

## Paket düzeyinde Turborepo yapılandırması yasaktır

Turborepo'yu yalnız kökteki `turbo.json` yapılandırır. Bir paketteki `turbo.json` veya `turbo.jsonc`, o paketin testlerini hiçbir iz bırakmadan `gate`'ten çıkarabilir. `scripts/ci/workspace.test.ts` kök dışındaki her böyle dosyayı reddeder ve `turbo run --dry=json` ile `test`, `typecheck` ve `lint` görevlerinin **her** workspace paketi için koştuğunu doğrular; `turbo.jsonc` kritik yoldadır ve `test-tamper` için kapı dosyasıdır.

## Veritabanı işleri

| İş | Koştuğu | Kapsadığı dosyalar | Zaman sınırı |
|---|---|---|---|
| `db-tests (db-package)` | `pnpm test:db` zincirinin `@aibos/db` komutu | `packages/db` altındaki `*.db.test.ts` | 20 dk |
| `db-tests (scripts)` | zincirin `vitest run --dir scripts` komutu | `scripts/` altının `*.db.test.ts` dosyaları | 20 dk |
| `db-tests (poc)` | zincirin `vitest run --dir poc` komutu | `poc/` altının `*.db.test.ts` dosyaları | 20 dk |
| `db-tests (other-suites)` | zincirin diğer komutları | diğer paketlerin `*.db.test.ts` dosyaları | 20 dk |
| `db-leak (mutation-1)` … `(mutation-4)` | `pnpm test:leak` yalnız `mutation.db.test.ts`, `LEAK_MUTATION_SHARD=1/4` … `4/4` | o dosyanın durumlarının dörtte biri | 25 dk |
| `db-leak (catalog-and-behaviour)` | `pnpm test:leak`, mutation dışındaki dosyalar | `test/leak-gate/` altındaki diğer bütün `*.test.ts` | 25 dk |
| `db-check` | `pnpm db:check --base <taban>` | migration'lar | 10 dk |

Her iş `scripts/ci/db-integration.sh <db-tests|db-leak|db-check>` koşar: Compose veritabanını `-ci` ile biten bir projede kendisi için başlatır, `gate.sh`'nin aynı adlı adımını koşar, hata olursa container loglarını basar, her durumda ortamı siler. `db-tests` ve `db-leak` adımları `DB_SHARD` varsa yalnız o parçayı koşar; `db` adımı onu hiç okumaz. Argümansız betik `db` adımının tamamını koşar; argüman olarak verilen `pnpm` betiklerini veritabanı açıkken ardından koşar, `--no-gate` ile yalnız veritabanını başlatır (gecelik `stability`). `db-tests`, `db-leak` ve `db-check` adımlarının komutları birlikte `db` adımınınkilere eşittir (`gate.test.ts`). `ci.yml`, `post-merge.yml` ve `nightly.yml` aynı üç işi taşır; yapı testi her birini **bütünüyle** (adım, matrix, sınır, değişken) karşılaştırır, tek fark `db:check` tabanıdır. Hiçbir veritabanı işi yol koşulu, `if` veya `continue-on-error` taşımaz.

**Veri dizini bellektedir (yalnız CI).** `db-integration.sh` `AIBOS_DB_IN_MEMORY` değişkenini kurar; `scripts/dev/db` o zaman `infra/compose/compose.ci.yml`'yi ekler ve `pgdata` volume'u en çok 4 GB'lık bir tmpfs olur. Sunucu ve bütün ayarları geliştiricininkiyle aynıdır: `fsync`, `full_page_writes` ve `synchronous_commit` açık kalır (`fsync` çalışır, yalnız hemen döner). Yerel geliştirme volume'unu korur: `scripts/dev/db` değişkeni adı `-ci` ile bitmeyen projede reddeder. Hiçbir test PostgreSQL'i veriyi koruyarak yeniden başlatmaz; yeniden başlatan bir test eklenirse bu düzen veriyi kaybeder. Kendiliğinden testler: değişkenin verilmesi (`db-integration.test.ts`), dosyanın yalnız o zaman eklenmesi (`db.test.ts`), volume dışında hiçbir şeyin değişmemesi (`compose-config.test.ts`).

**`db:check` tabanı:** PR'da hedef dal; `next` veya `main`'e `push` sonrasında (`post-merge.yml`) push'tan önceki commit (`github.event.before`, çözülemezse hata); yerelde `origin/next`. Geçmişin tamamı gerekir (`fetch-depth: 0`); bilinmeyen ref veya sığ klon hatadır. Migration kuralları: [infra/README.md](../../infra/README.md).

### Sızıntı kapısının parçaları

`scripts/ci/leak-shards.ts` her parçayı adlandırır; matrix bu adların tamamıdır. İki düzeyde bölünür:

- **Dosya:** her dosya adıyla yazılır, kalıp yoktur. Parça koşmadan önce listeler, filtresiz `pnpm test:leak`'in Vitest'e göre topladığı dosyalarla karşılaştırılır; eksik, fazla, tekrarlı veya bilinmeyen dosya her parçayı kırmızı yapar (çıkış 2). Yeni bir sızıntı kapısı testi bir listeye yazılmadan hiçbir PR yeşil olmaz.
- **Durum (yalnız mutation):** `LEAK_MUTATION_SHARD=i/n` durumları (tablo, grup, ad) anahtarına göre sırayla dağıtır (`packages/testing/test/shard.ts`), koşum sırasına göre değil. Değişken **yoksa her şey koşar** (yereldeki varsayılan); boş, bozuk, aralık dışı veya `n`'si 4'ten farklı (`MUTATION_PARTS`, `shard.ts`) değer hatadır. Bütün paketi koşması gereken her giriş değişkeni kendisi siler: kök `test:leak` betiği (`env -u`), `run-tests.ts` (gecelik `stability`) ve `gate.sh`; bu yüzden shard işi Vitest'i aynı yapılandırmayla doğrudan çağırır (`leak-shards.ts`). Yapı testi değişkenin adını hiçbir iş akışı dosyasında kabul etmez. Parçalı koşumun son satırı `PARTIAL: mutation shard i of n, K of N cases` olur (`partial-reporter.ts`). Dosyanın son testi ("her kontrol bir kırıkla kırmızıya döndü") değişmeden **1. parçada** koşar: her kontrolü birlikte bildiren birkaç durum, durumların beklentilerinden seçilip 1. parçaya verilir. Seçim yetmezse 1. parça kırmızıdır.
- **Tamlık testi** (`scripts/ci/__tests__/leak-mutation-shards.test.ts`, veritabanısız): gerçek mutation dosyasının durumlarını Vitest'e listeletir (yalnız veritabanını açan modül yerine `test/leak-gate/listing/` konur) ve dört parçanın birleşiminin tam listeye eşit olduğunu, hiçbir durumun iki kez olmadığını doğrular. Dosya listesi için aynısı `leak-shards.test.ts`'tedir; matrix'ten eksilen parça `workflow.test.ts`'te kırmızıdır.

**Parça sayısını değiştirmek:** `leak-shards.ts` içindeki `MUTATION_SHARDS`, `shard.ts` içindeki `MUTATION_PARTS` ve üç iş akışındaki matrix birlikte değişir.

**Parçalar commit'ler arasında karşılaştırılamaz:** dağıtım, sabit bir anahtar sırası üzerinde konuma göredir; bir durum eklemek başkalarını parçalar arasında kaydırır. Bölünme yine tamdır, ama bir parçanın süresi başka bir commit'inkiyle karşılaştırılmaz. Sonraki bölme kuralı tek parçanın geçmişine değil, **işin bütün süresine** (`db-leak`: en uzun parça) bakar.

### Davranış kapısının süresi

`behaviour.db.test.ts` her yol ve tablo için bir test koşar (H-23); 60 s sınırı tek tablo içindir. Testler katalogdan üretildiği için şablon veritabanı ve kopyası dosya toplanırken kurulur: bu adımın zaman sınırı yoktur, takılırsa onu yalnız iş sınırı (25 dk) durdurur. Ölçüm (yerel, 4 çekirdek, makine başka işlerle paylaşılıyor; tek koşum; 10, 20 ve 40 tenant tablosu geçici bir fixture ile üretildi, yarısında bir foreign key):

| Tenant tablosu | Dosyanın süresi | En uzun test | Yük ortalaması |
|---|---|---|---|
| 10 | 79 s | 3,6 s | 4–7 |
| 20 | 128 s | 3,6 s | 4–6 |
| 40 | 260 s | 3,9 s | 4–9 |

Tablo başına yaklaşık 6 s (yük 15–18 iken bir tabloluk test 7,4 s'ye çıktı). Mutation parçaları ayrıca büyür: durum sayısı tabloyla, her durumun süresi de (bütün tabloları doldurur) tabloyla artar; izleyen ölçüt aşağıdaki tablodadır.

`db-leak (catalog-and-behaviour)` işinin 8 dakikalık bölme eşiğine yerel hızla **40–50 tenant tablosunda** varması beklenir (GitHub'da ölçülmedi). O zaman `behaviour.db.test.ts` kendi parçası olur; aşılırsa yollar (`PATHS`) ayrı parçalara dağıtılır.

**Bundan önce gelen sınır:** `scripts/ci/__tests__/leak-gate.db.test.ts` bu dosyayı iki kez alt süreç olarak koşar ve test başına 300 s bekler. Dosyanın süresi oraya yaklaşık **40 tabloda** (yüklü makinede daha önce) varır; o görev sınırı yükseltmeden alt sürecin ne koştuğunu yeniden düzenler.

### Durum başına zaman sınırı

Mutation durumlarının sınırı `CASE_TIMEOUT` = **240 s** (`mutation.db.test.ts`); diğer sızıntı testleri 60 s'de kalır (`vitest.leak.config.ts`). Sınır bir zaman bütçesidir, hiçbir doğrulamayı değiştirmez; takılan durum yine kırmızıdır. Bu **elle doğrulandı** (veritabanı kopyası hiç açılmayan bir stub ile: `Test timed out in 240000ms`, çıkış 1, 242 s); otomatik testi **yoktur**, çünkü her koşuma dört dakika eklerdi. Dayanağı: dört parçanın yerel koşumunda (dört çekirdek, başka paketlerle yüklü, yük ortalaması 13–26; tek koşum) en yavaş meşru durum **79,5 s** (`app.membership`); sınır bunun **3 katı**, yukarı yuvarlanmış. 60 s'lik eski sınır yüklü makinede 11–13 durumu doğrulama hatası olmadan düşürüyordu. Bir parçada durumlar yine sekizli koşar: parça sayısı tek bir durumun süresini kısaltmaz.

### Sonraki bölme ve sınır artışı

| Gözlem (GitHub koşumundan; `gate` işinin süre tablosu ve `verbose` log) | Yapılacak |
|---|---|
| `db-leak` mutation parçalarının en uzunu **8 dakikayı** geçer | `MUTATION_SHARDS` artırılır |
| `db-leak (catalog-and-behaviour)` 8 dakikayı geçer | en uzun dosya (`gate.db.test.ts` ya da `behaviour.db.test.ts`, loga bakılır) ayrı parça olur |
| `db-tests` parçalarından biri 8 dakikayı geçer | `suite-shards.ts`'te yeni adlı parça (bir `test:db` komutu daha ayrılır); `db-package` büyürse `@aibos/db` dosya bazında bölünür |
| `ci-selftest` parçalarından biri 8 dakikayı geçer | `suite-shards.ts`'te üçüncü parça ya da ağır dosyalar yeniden dağıtılır; tek dosya (`boundaries.test.ts`) tek başına sınıra yaklaşırsa dosya bölünür |
| `test` 8 dakikayı geçer | paket testleri paket bazında parçalanır, aynı tamlık testiyle |
| en yavaş mutation durumu **80 s**'yi (sınırın üçte biri) geçer veya bir durum zaman aşımına uğrar | `CASE_TIMEOUT` = ölçülen en yavaşın 3 katı; ölçüm buraya yazılır |

Yeni adlı parça eklerken üç iş akışındaki matrix (`ci-selftest` yalnız `ci.yml`'de) birlikte değişir; yapı testi uyuşmazlığı yakalar.

**Gecelik `stability`:** veritabanı paketlerini art arda üç kez koşar ve büyük olasılıkla 45 dakikalık sınırını aşar. Yeşil değil **kırmızı** biter. Gecelik zamanlama açılmadan önce kendi görevini alır (varsayılan dal henüz `main` olmadığı için bugün koşmaz).

**Bu değişikliğin PR koşumunda ölçülen süreler** (2026-12-23, aynı commit'in iki koşumu; barındırılan koşucularda süre koşumdan koşuma değişir):

| İş | Süre |
|---|---|
| `db-tests` | 329 s, 347 s |
| `db-leak (mutation-1)` … `(mutation-4)` | 78–123 s |
| `db-leak (catalog-and-behaviour)` | 125 s, 159 s |
| `db-check` | 32 s, 36 s |
| en yavaş mutation durumu | 16,1 s (ortanca 6,2 s; 2 × 263 durum) |

İş sınırları (20, 25, 10 dk) yukarıdaki 8 dakikalık eşiğin en az 1,25–3 katıdır ve yerelde yüklü makinede ölçülen iş sürelerinin (`db-tests` 632 s, mutation parçaları 256–405 s, `catalog-and-behaviour` 501 s, `db-check` 18 s; tek koşum) en az 1,9 katıdır. GitHub'daki gerçek süreler yalnız PR koşumundan okunur. Bölmeden önce tek iş 12–16,5 dakikaydı (sınır 20).

### İşler tekilleştirildikten sonra ölçülen süreler (H-15)

Önce (PR #20 koşumu, 2026-12-23): `test` 504 ve 520 s, `ci-selftest` 324 s, `db-tests` 373 ve 454 s, bütün koşum yaklaşık 12 dakika.

Sonra (PR #21, 2026-12-23; aynı commit'in dal ve PR koşumu):

| İş | Süre |
|---|---|
| `test` | 40 ve 45 s |
| `ci-selftest (scans)` | 157 ve 173 s |
| `ci-selftest (gates)` | 234 ve 312 s |
| `db-tests (db-package)` | 185 ve 190 s |
| `db-tests (other-suites)` | 213 ve 285 s |
| `db-leak (catalog-and-behaviour)` | 233 ve 249 s |
| bütün PR koşumu | 7 dk 18 s |

En uzun iş 312 s iken koşumun 7 dakikayı aşması kuyruktandır: aynı commit'in dal ve PR koşumları aynı koşucu sınırını paylaşır; bir iş başlamak için 4 dakikaya kadar bekledi.

## Sızıntı kapısı (`test:leak`)

`pnpm test:leak` (`packages/testing`, Turborepo'dan geçmez, önbellek yoktur) bulunan bütün gerçek migration'ları geçici bir veritabanına uygular ve son durumu `pg_catalog`'dan yargılar: sıfır ihlal beklenir. Aynı koşum kapının kendi testlerini de içerir (gerçek şema ve örnek tablolarda yeşil, her kural için kırmızı). `db` adımının, dolayısıyla `db-leak` işinin parçasıdır ve her zaman tam koşar (CI'da parçaların birleşimi olarak). Kurallar, tenant tablosu sözleşmesi, izin listesi ve sınırlar: [leak-gate/README.md](../../packages/testing/src/leak-gate/README.md).

**Davranış ve mutation (T2, T8).** Aynı komut, gerçek migration'lar ile örnek tabloların şemasında, katalogdaki **her** tenant tablosuna gerçek PgBouncer üzerinden uygulama rolleriyle iki yönde çapraz tenant deyimleri çalıştırır; `SECURITY DEFINER` fonksiyonları ve view'ları iki uygulama rolüyle dener; bağlantı yeniden kullanımını, index planlarını ve izolasyon bilerek bozulunca paketin kırmızıya döndüğünü sınar (her kırık × her tablo ayrı test). Global tablolar ve giriş öncesi rolün (`app_auth`) bir kişi için gördükleri de aynı komutta denenir. Fabrikası olmayan tablo kırmızıdır. Komutun sızıntıda gerçekten sıfırdan farklı çıktığını `pnpm test:db` içindeki `scripts/ci/__tests__/leak-gate.db.test.ts` kanıtlar (`LEAK_GATE_EXTRA_MIGRATIONS` yalnız test migration'ı **ekler**). Denetlenen tablolar loga yazılır. Davranış kapısı her yol ve tablo için ayrı bir testtir, katalogdan üretilir; süresi [tablo sayısıyla](#davranış-kapısının-süresi) artar, tek bir testinki artmaz. Paketi durum, tablo veya deyim eksilterek ya da örnekleyerek kısaltmak **owner onayı** ister.

**FK eylemleri ve `tenant_id` varsayılanı:** FK eylemleri RLS'siz çalışır. Bu yüzden `tenant_id`'yi yazan `SET NULL`/`SET DEFAULT` eylemi ve kanonik context ifadesi olmayan her `tenant_id` varsayılanı istisnasız ihlaldir.

**View ekleyen migration:** varsayılan yetkiler view'a yazma yetkisi de verir; sütunların bir bölümünü gösteren view'da migration `INSERT, UPDATE, DELETE` yetkilerini geri almalıdır.

**Uygulama kodu:** `MERGE … ON true` yazılmaz (başka tenant'ın satırı olup olmadığını ele verir); her zaman anahtar üzerinden birleştirilir.

**Yalnız katalog kapısının gördüğü policy kırıkları:** başka bir ayara, satır içeriğine veya sabit bir tenant'a bağlı açılan ya da context yokken sabit bir tenant'a düşen policy; davranış kapısı bu değerleri bilemez, katalog kapısı metni birebir karşılaştırdığı için reddeder.

**Extension:** şu an fonksiyonu olan hiçbir extension desteklenmiyor; izin listesine girdi yazmak yetmez. Extension migration'la değil cluster bootstrap'ı ile kurulur; ilk ihtiyaç duyan görev (`pg_trgm`, `citext`, `pgvector`) yolu tasarlamalı (`database.sql` içinde superuser olarak kurulum, `REVOKE EXECUTE … FROM PUBLIC`, fonksiyon başına açık `GRANT`, extension adını, sürümünü ve yetki verilen fonksiyonları yazan girdi) ve kapıyı yeşil durumuyla genişletmelidir.

**Sınırlar:** girdi yazıldıktan sonra değişen fonksiyon gövdeleri (hash ile sabitlenenler hariç); global tablolardan tenant tablolarına zincirleme silme; kapı migration'lardan yeni kurulan veritabanını yargılar, çalışan ortamdaki elle değişiklik görülmez; kütüphane şemasında `tenant_id` sütunu olmadan müşteri verisi tutan tablo otomatik tanınamaz (girdi eklenirken ve kütüphane yükseltilirken inceleme noktasıdır).

**Yerelde ne birlikte koşabilir:** tek sakıncalı dosya `gate.db.test.ts`'tir: cluster genelindeki rolleri geçici olarak değiştirir. Bu yüzden `pnpm test:leak` dosyaları sırayla koşar ve **tam** `pnpm test:leak`, aynı cluster'da `pnpm test:db` veya ikinci bir `pnpm test:leak` ile aynı anda koşturulmaz (yalnız yalancı kırmızı verir, yalancı yeşil vermez). `pnpm test:db`'nin son parçasında `check-migrations.db.test.ts` ile `leak-gate.db.test.ts` birlikte koşar; ikincisi `pnpm test:leak`'i yalnız `behaviour.db.test.ts` için alt süreç olarak başlatır. Bu zararsızdır: ikisi de rol oluşturmaz veya değiştirmez, her biri yalnız kendi geçici veritabanlarında çalışır; alt süreç rolleri yalnız okur. Her worktree kendi Compose projesini kullanır. Yarıda kesilen koşum geride rol bırakabilir; kapı `pnpm db:reset`'e kadar kırmızı kalır.

## `db:check` kuralları

**Migration ekleyen PR**, birleştirilmeden önce güncel hedef dalın üzerine alınır (rebase) ve `gate` yeniden koşar; bunu koordinatör yapar. Aksi hâlde daha eski zaman damgalı bir dosya sonradan birleşebilir: o dosyayı görmemiş, yenisini uygulamış veritabanları sonraki her migration'ı reddeder. Merge sonrası koşum bunu ancak birleştikten sonra yakalar.

**Kırmızı olanlar (önceki sürüme göre):** silinen veya yeniden adlandırılan nesne; değişen tip; yeni zorunluluk veya kısıt; adı aynı kalıp tanımı değişen ya da silinen unique/primary key/exclusion; kaybolan varsayılan değer (nullable sütunda da); değişen fonksiyon argümanları veya sonuç tipi; policy, `CHECK` veya varsayılan değerin kullandığı fonksiyonun tanımı; mevcut tabloda yeni, değişen ya da silinen trigger veya rule; geri alınan yetki; açılan, zorlanan veya daraltılan RLS; her şemada `security_invoker = true` olmayan veya `scripts/ci/check-migrations/allowed-views.txt` içinde listelenmeyen view ve her materialized view.

**Sahibinin göremediği satırlar (yeni her dosya, tek tek uygulanırken).** Migration'lar tabloların sahibi olarak koşar; `FORCE` altındaki ve sahibine her satırı gösteren policy'si olmayan tabloda sahibi hiç satır görmez. Kırmızıdır (`unseen-rows.ts`, `bodies.ts`):

- böyle bir tabloyu `NO FORCE` kaldırmadan okuyan veya yazan, planlanan her ifade (foreign key denetiminin iki tarafı dahil);
- `INSERT`, `UPDATE`, `DELETE` veya `MERGE` içeren ve böyle bir tablonun adını anan `DO` bloğu ya da fonksiyon gövdesi, dosyanın onu çalıştırdığı yerin çevresinde o tablonun `FORCE`'u kaldırılmamışsa (metin taraması, gerekenden sıkıdır);
- `FORCE` veya row-level security'nin geri konmaması;
- dosya başında gizlemeyen ama sonunda gizleyen tabloya yazılması veya onunla key eklenmesi (policy silme, restrictive policy, `FORCE` açma).

İstisna: kolonlarından en az biri aynı dosyada nullable, default'suz ve generated olmadan eklenen `MATCH SIMPLE` key'in denetimi; o dosya tabloya yazmıyor, `FORCE`'u kaldırmıyor ve tabloyu yeniden yazdırmıyorsa.

**Sınırı:** bu denetim hiçbir ifadeyi satır üzerinde koşturmaz; bir veri doldurma satırlı bir testle kanıtlanır. Görmedikleri: çalışma anında birleştirilen tablo adı; dosyadan önce var olan trigger'ın gövdesi; istisna edilen key'in altında domain default'u veya tablo kalıtımıyla dolan satırlar; kendisini izleyeni silen (aldatmak için yazılmış) migration.

**Ek açıklamalar** dosyanın başındaki satırlardır (ilk başka satırdan sonrası okunmaz): `-- contract: …`, `-- isolation: …`, `-- supersedes: …`. Bir dosyada `contract` veya `isolation`'dan yalnız biri bulunur; ikisi de gerekiyorsa iki dosyaya bölünür. `supersedes` ikisinden biriyle birlikte yazılabilir.

**İzolasyon kuralı (RLS'li mevcut tabloda; yeniden adlandırılsa da).**

| Değişiklik | Kural |
|---|---|
| RLS kapatma veya `FORCE` kaldırma | Reddedilir; hiçbir açıklama kabul ettiremez |
| Herhangi bir policy'nin eklenmesi, değiştirilmesi, yeniden adlandırılması, silinmesi (permissive veya restrictive) | `-- isolation: <önceki migration> covers policy app.t.ad -- <gerekçe>` |
| Bir policy'nin kullandığı fonksiyonun değişmesi | Aynı `isolation` açıklaması (`covers function app.f()`) |
| Diğer her şey | `contract` |

`contract` hiçbir izolasyon değişikliğini kabul ettirmez. Kabul edilen izolasyon değişiklikleri logda ve iş özetinde ayrı başlık altında listelenir. **Açıklama, genişletilmiş bir policy'yi kabul edilebilir yapmaz:** son durumu katalog sızıntı kapısı (H-09) yargılar; H-09 birleşmeden hiçbir ürün tablosu eklenmez. Yeni bir tabloyu RLS, `FORCE` ve policy ile kurmak açıklama gerektirmez.

**Contract (bilinçli kaldırma) ve `isolation` sözdizimi:** `-- <contract|isolation>: <migration dosyası> covers <tür> <ad>[; <tür> <ad>] -- <gerekçe>`. Dosya hedef dalda veya aynı değişiklikte daha önceki bir migration'dır. Türler: `table`, `foreign table`, `view`, `materialized view`, `sequence`, `composite type` (hepsi `şema.ad`); `column şema.tablo.sütun`; `constraint şema.tablo.ad`; `index şema.ad`; `function şema.ad(tipler)`; `type şema.ad` (enum, domain); `trigger`, `rule`, `policy` `şema.tablo.ad`; `schema ad`. Yalnız yazılan nesnelerin bulguları kabul edilir (`db:check` eksikleri yazdırır); kendi dosyasının yaptığı hiçbir şeyle eşleşmeyen bir ad hatadır. Aynı nesneyi yeniden değiştiren her dosya kendi açıklamasını taşır. Kabul edilenler her koşumda loga ve CI iş özetine yazılır.

**Sırası bozulan migration** (eski damgalı dosya `A`, yeni damgalı `B`'den sonra hedef dala ulaştıysa). `A` silinmez, yeniden adlandırılmaz, değiştirilmez. Tek onarım yolu:

1. Zaman damgası hepsinden sonra olan yeni bir dosya `C` eklenir; başında `-- supersedes: <A dosyasının adı> -- <gerekçe>` satırı bulunur; `C` bir şey kaldırıyorsa altına `contract` satırı yazılır.
2. `C`, `A`'nın yaptığını **idempotent** biçimde yapar (`IF NOT EXISTS`, koşullu `DO`): `A`'yı uygulamış veritabanında da uygulamamış olanda da aynı şema çıkmalıdır.
3. Koşucu `A`'yı yalnız sırası geçmiş olduğu veritabanında atlar ve bunu loglar; sırası gelen veritabanında yine uygular. `db:check`, `A`'sız veritabanını ayrıca kurup aynı şemaya ulaştığını doğrular (sütun sırası hariç).
4. PR kritik yoldadır; inceleyen `C`'nin `A`'yı gerçekten karşıladığına (veri değişiklikleri dahil) bakar.

İşaret silmeyi gizleyemez: `A` depoda durmak zorundadır (yoksa `db:check` ve koşucu reddeder). `A`'ya bağımlı bir sonraki migration varsa onarım ondan önce yapılmalıdır.

**Taban ve ilk koşum:** taban, denetlenen commit'in kendisiyse hiçbir şey karşılaştırılmayacağı için `db:check` hata verir (çıkış 2); istisna: commit edilmemiş migration değişikliği, tabanda hiç migration olmaması ya da `next`/`main` dışında, kendi commit'i olmayan bir dalın `push` koşumu ("nothing to check" yazılır; bugün hiçbir iş akışı görev dalı push'unda `db:check` koşmaz). Kendi commit'i olmayan bir kopyada `DB_CHECK_BASE=HEAD~1 GATE_DB=1 pnpm gate`. Çıkış kodu: 1 bulgu, 2 denetlenemedi.

**Sınırlar.** Uyumluluk karşılaştırması yalnız kataloğa bakar; şunları görmez (satır denetiminin sınırları yukarıdadır): değişen view sorgusu; policy, `CHECK` ve varsayılan değerin kullanmadığı fonksiyonların gövdesi (trigger fonksiyonları dahil); değişen (kaldırılmayan) varsayılan değer; silinen unique olmayan index; mevcut veriye veya kilitlere bağlı hatalar. Bootstrap dosyası `initdb/per-database/database.sql` önceki sürümle karşılaştırılmaz. `app_owner` her korumayı kaldırabilir: denetimi aldatmak için yazılmış bir migration'ı yalnız inceleme yakalar.

**Kural:** katalog sızıntı kapısı (H-09) birleşmeden hiçbir ürün tablosu eklenmez.

## `promotion-guard`

Yalnız `main` hedefli PR'larda karar verir. Kritik yola (`scripts/ci/critical-paths.txt`) dokunmayan **ve** test kurcalama denetiminde bulgusu olmayan fark geçer. Ötekiler `owner-approved` ister. Denetim sonucu yoksa veya okunamıyorsa kontrol, etiket olsa da kırmızıdır.

**Onay nasıl verilir:** depo sahibi `owner-approved` etiketini **son commit'ten sonra** ekler. Kritik ya da bulgulu bir değişiklik yalnız bu etiketleme olayının başlattığı koşumda yeşil olur. Sonraki her olay (yeni commit, yeniden açma, etiket kaldırma, başka bir etiket ekleme) kontrolü yeniden kırmızıya çevirir; etiket kaldırılıp yeniden eklenmelidir. Betik ayrıca GitHub API'sinden etiketin hâlâ PR'da olduğunu ve PR'ın son commit'inin değerlendirilen commit olduğunu doğrular (eski bir koşumun yeniden çalıştırılması geçmez); API hatasında kırmızıdır.

**Neye bakılır:** PR'ın kendi farkı (`base...head`) ile birleşmenin hedef dalda değiştireceği dosyaların birleşimi.

**Hangi kurallarla:** iş akışı önce hedef commit'in koşucusunu (`run-promotion-guard.sh`), sonra PR'ınkini başlatır; ikisi de geçmelidir. **Her koşucu yalnız yanındaki dosyalarla karar verir** (sınıflandırma listesi, `test-tamper.ts`, karar betiği): bir sürüm ötekinin betiklerini çağırmaz, bu yüzden bir betiğin adını ya da argümanlarını değiştirmek hedef dalın koşucusunu bozmaz. Hedef commit'te koruyucu dosyalarından biri yoksa (ilk terfi dahil) onay şarttır; eksik dosyaların yanında değişikliğin kritik yolları ve bulguları da listelenir.

**Test kurcalama denetimi burada yeniden koşar** (PR farkı için ve birleşme farkı için, `GITHUB_TOKEN` verilmeden), `test-tamper` işinin çıktısına güvenmez. Listede `hard` bulgular en üstte, sonra silinen veya zayıflayan testler, en sonda `gate-file` gelir; her satırda düzey, listeden önce kural başına sayı yazar. Sonuç hiç verilmezse (denetimden önceki koşucu) yalnız onaylı koşum geçer.

**Denetimin TypeScript'i:** hedef commit'in `package.json`'ında yazan sürüm `npm pack` ile indirilir, SHA-512 özeti **hedef commit'in `pnpm-lock.yaml`'ındaki** özetle karşılaştırılır; uymazsa veya girdi yoksa kırmızıdır. PR'ın kurulumu bu işte çalışmaz. Hedefte tam sürüm yoksa (ilk terfi) PR'ın sürümü PR'ın lockfile'ına karşı doğrulanır ve onay şart olur.

`main` dışındaki PR'larda iş `promotion-guard (not applicable)` adıyla görünür, engel oluşturmaz ve kritik yolları iş özetine (job summary) yazar (`report-critical.sh`; varsa hedef daldaki kopyası koşar). Sınıflandırma hem PR'ın hem hedef commit'in listesiyle yapılır; sınıflandırılamayan değişiklik kritik sayılır. `push`'ta koşmaz.

## Test kurcalama denetimi (`test-tamper`)

`scripts/ci/test-tamper.ts`; yeni bağımlılık yoktur, test çağrılarını TypeScript derleyici API'si ile bulur (string ve yorum içindeki metin sayılmaz, biçimlendirme çağrıyı gizlemez).

**Ne karşılaştırılır:** `base` ile `head`'in ortak atası → `head`. PR'da PR'ın iki ucu; `next`/`main` push'unda (`post-merge.yml`) push'tan önceki commit (yoksa bir önceki commit); yerelde `next` ile ortak atadan itibaren, commit edilmemiş dosyalar dahil. Görev dalı push'unda koşmaz. Karşılaştıracak bir şey bulunamazsa, klon sığsa veya ref bilinmiyorsa kırmızıdır (çıkış 2). Elle: `node scripts/ci/test-tamper.ts --base <ref> --head <ref>`.

**`hard` (her yerde kırmızı; yalnız farkta **eklenen** sayılır):**

| Kural | Ne |
|---|---|
| `test-switched-off` | test dosyasına veya test yardımcısına (`__tests__/`, `test/`, `tests/`) eklenen `.only`, `.skip`, `.todo`, `.fails`, `.fixme`, `skipIf`/`runIf`, `xit`/`xtest`/`xdescribe`, `fit`/`fdescribe`, `{ skip/only/todo/fails }` seçeneği (aynı dosyada tanımlı nesne dahil), `ctx.skip()`/`context.skip()`, hesaplanan üye (`it[x]`), gövdesiz test. İçe aktarılan yardımcılarda değeri sayı olan seçenek (`{ skip: 10 }` sayfalama) anahtar sayılmaz. `vitest.setup.*` da taranır. `e2e/` altında (tarayıcı paketi) `skip`, `fixme`, `fail` ve `only` hangi nesneye ait olursa olsun sayılır (`testInfo.skip()`, `const { skip } = testInfo` dahil). Zaten atlanmış bir testin yalnız adını değiştirmek bulgu değildir |
| `test-commented-out` | yorum satırına alınmış test çağrısı |
| `failure-ignored` | workflow, `scripts/ci/` betiği veya `package.json` script'ine eklenen `\|\| true` (`\|\| :`, `\|\| exit 0`) ya da `continue-on-error` |
| `pass-with-no-tests` | testi olan bir paketin script'ine eklenen `--passWithNoTests` |

**`needsOwner` (PR'ı `next`'e girişte durdurmaz; `main`'e terfide owner onayı ister):** `test-file-removed` (silinen veya adı değişen test dosyası), `fewer-tests` (dosyadaki test sayısı, `each` tablo satırları dahil, azaldı), `fewer-assertions` (`expect`/`assert` çağrısı azaldı), `conditional-test` (test gövdesine erken `return` ya da test çağrısının çevresine koşul eklendi); bu iki kural iki tarafta da aynı başlığı taşıyan testlerde test test, diğerlerinde dosya toplamıyla karşılaştırır, `test-symlink`, `lowered-threshold` (`MIN_*` sabitleri, coverage eşikleri, `*threshold*.json|yaml`), `allowlist-entry`, `gate-file` (kapı dosyası; `package.json`'da bağımlılık dışındaki değişiklik dahil). `packages/testing/src/leak-gate/` ve `packages/testing/test/leak-gate/` de kapı dosyasıdır: izin listesine eklenen satır ve düşürülen `MIN_*` değeri aynı kurallarla bulgudur, `snapshots-bulk` (5'ten fazla snapshot dosyası), `snapshots-without-source`.

Bulgular çıktıya, iş özetine (job summary), uyarı notu (annotation) olarak ve `dist/test-tamper.json` dosyasına yazılır.

**İstisna yoktur.** `hard` bulgu `next`'e giren her PR'ı durdurur (`test-tamper` işi `gate` içindedir; `gate` `main`'de de zorunludur); yolu değişikliği geri almaktır. `promotion-guard` içinde ise `hard` bulgular owner etiketiyle onaylanabilir: hedef daldaki eski bir kopyanın yanlış alarmı terfiyi sonsuza dek kilitlemesin diye (koordinatör kararı, iki inceleme de doğruladı). `needsOwner` bulgusunu yalnız depo sahibi kabul eder. Yanlış alarm, betiğin kendisi düzeltilerek giderilir (kritik yol).

**Test fonksiyonu sayılanlar:** çatıların adları; hangi modülden gelirse gelsin test adı gibi okunan adlı içe aktarımlar (`dbTest`, `describeWithDb`); `import * as x` yalnız test çatısı (`vitest`, `node:test`, `@playwright/test`) veya adı/yolu test yardımcısı olduğunu söyleyen modüller için ve yalnız test fonksiyonu üyeleri (`x.it`).

**Sınırlar (bağımsız inceleme yakalamalıdır):** aynı sayıda doğrulamayla daha zayıf bir eşleştirici (`toBe` yerine `toBeDefined`), değiştirilen beklenen değer, inline snapshot düzenlemesi, test edilen kodun mock'lanması, bir kaynak değişikliğinin yanında güncellenen birkaç snapshot dosyası. Ayrıca döngüyle üretilen testlerin azalması ve alışılmadık bir adla içe aktarılan test fonksiyonu görülmez.

## Sır taraması (`secret-scan`)

`scripts/ci/secret-scan.ts`; motor sabit sürümlü `gitleaks` (MIT, `scripts/ci/gitleaks.ts`). Sürüm arşivi her kullanımdan önce SHA-256 ile doğrulanır; arşiv yoksa veya özet tutmuyorsa kırmızıdır. Tarama ağa çıkmaz; indirme yalnız `pnpm gitleaks:install` ile olur (token gerekmez).

- **Ne okunur:** izlenen dosyalar (index ve çalışma ağacı) ve aralıktaki her commit'in eklediği veya değiştirdiği dosyalar, dosya adları, commit mesajı ve commit başlığı (author/committer adı ve e-postası), aralıktaki commit'leri gösteren annotated tag'lerin mesajı. Eklenip sonra silinen sır da bulgudur. **Dokümantasyonda sır biçimli örnek metin yazılmaz;** kalıp sözle anlatılır (kapı ilk gerçek koşusunda koordinatörün kendi ilerleme notunu bildirdi). İçerik git'ten doğrudan okunur: `.gitattributes`, `.gitleaksignore`, `.gitleaks.toml`, `gitleaks:allow` yorumu ve gitleaks'in dosya adı istisnaları taramayı etkilemez. gitleaks büyük dosyayı parça parça okurken sınırdaki değeri kaçırdığı için içerik ona 48 KB'lık, 8 KB örtüşen parçalar halinde verilir.
- **Aralık** (`git-range.ts`): PR'da `base..head`; `next`/`main` push'unda (`post-merge.yml`) bütün geçmiş (squash commit mesajı dahil); görev dalı push'unda (`branch-push.yml`) ve yerelde `next` ile ortak atadan itibaren; o da yoksa bütün geçmiş. `push` olayında ayrıca `github.event.before` klonda varsa ondan itibaren olan commit'ler de okunur. Sığ (shallow) klon veya bilinmeyen ref hatadır.
- **Kurallar:** `secret-rules.toml` (depo kuralları; her birinin testte pozitif örneği vardır) ve ayrıca gitleaks'in varsayılan kuralları. Parola adları (`PGPASSWORD`, `*_PASSWORD`, `password:`, `*_PASS`, `pwd`), SQL `PASSWORD '…'` ve `Authorization: Basic/Bearer` 8 karakterden itibaren aranır; `<password>`, `changeme`, `example`, `${…}` gibi yer tutucular bulgu değildir. Adı açıkça parola olan atamalarda (ortam değişkeni, `_PASS` ile biten adlar, YAML anahtarı, SQL) değerin harf/rakam karışımı istisna sağlamaz; yalnız kaynak dosyalarda (`.ts`, `.js`) tırnaksız bir değişken adı ya da fonksiyon çağrısı ifade sayılır; başka dosyalarda parantezli değer de bulgudur. `.ts`/`.js` dosyalarındaki bu istisna yorumların ve template string'lerin (ör. gömülü YAML) içinde de geçerlidir: orada tırnaksız yazılan camelCase veya noktalı bir değer raporlanmaz. `.env*` (`.env.example` dışında) ve `.secrets/` altındaki dosyalar da bulgudur.
- **Çeviri dosyaları** (yalnız `apps/**` ve `modules/**` içindeki `**/locales/**` ve `**/i18n/**` altındaki `.json`): **rakam içermeyen** bir değer için yalnız ada bakan atama kuralları (parola ya da anahtar adına verilen değer) uygulanmaz; sağlayıcı biçimleri, private key, URL parolası ve gitleaks'in entropi kuralı aynen uygulanır.
- **Çıktı** değeri hiçbir zaman yazmaz: dosya, satır, commit, kural.
- **Sınırlar:** sıkıştırılmış veya şifrelenmiş içerik açılmaz. Öneksiz belirteçler (ör. Cloudflare, Hetzner) yalnız yanlarındaki addan tanınır. 8 KB'tan uzun tek bir değer parça sınırında bölünebilir. Tag push'u bu iş akışını başlatmaz: eski bir commit'e sonradan eklenen tag'in mesajı ancak bütün geçmiş taramasında okunur.

**İstisna eklemek** (yalnız yanlış alarm için): `node scripts/ci/secret-scan.ts --hashes` çıktısındaki özetle `scripts/ci/secret-allowlist.txt` dosyasına `<yol> <kural> <sha256> <gerekçe>` satırı eklenir (commit mesajı için yol `commit-message`). Yalnız yol veya yalnız kural istisnası yoktur; izlenen dosyalarda ve geçmişte hiçbir bulguya uymayan satır kırmızıdır. `forbidden-file` bulgusunun istisnası yoktur.

## Bağımlılık politikası (`dependency-policy`)

`scripts/ci/dependency-policy.ts`:

- **Ortam:** ayarları ezen `pnpm_config_*` / `npm_config_*` değişkeni varsa kırmızı (`gate.sh` bunu her adımdan önce de denetler).
- **pnpm ayarları** (dosyada ve etkin yapılandırmada): `minimumReleaseAge` ≥ 4320 ve strict, `saveExact`, `strictDepBuilds`, `blockExoticSubdeps: true`, `trustPolicy: no-downgrade`, `verifyDepsBeforeRun: error` (`pnpm run` kendiliğinden kurup lockfile'ı düzeltemez). `pnpm-workspace.yaml` yalnız izinli anahtarları taşır (`pnpm-env.ts` içindeki `WORKSPACE_KEYS`); başka her anahtar kırmızıdır. `allowBuilds` ve `patchedDependencies` girdisi gerekçe yorumu ister; yama dosyası `patches/` altında olmalıdır. `.pnpmfile.*` yasaktır. Ortamda `verify_deps_before_run` yalnız `false` veya `error` olabilir.
- **Belirteçler:** dış bağımlılık tam sürüm, workspace bağımlılığı `workspace:*`. `overrides` tam sürüm ister. **Tek başka biçim, bir kenarın kaldırılmasıdır** (`'üst>alt': '-'`): yalnız betikteki kapalı listede (`REMOVED_PEERS`) gerekçesiyle yazan çift için ve yalnız registry, kilitli sürümün o paketi **isteğe bağlı peer** olarak bildirdiğini söylüyorsa (pnpm kaldırılan peer'ı lockfile'a da yazmaz; sorgu audit ile birlikte, yani her manifest, lockfile veya `pnpm-workspace.yaml` değişikliğinde koşar). Listede olup dosyada olmayan kaldırma ve listedeki pakete verilen her başka override kırmızıdır.
- **Lockfile:** manifestlerle uyumlu; her paket npm registry'den ve sha512 özetli.
- **Lisans:** `license-allowlist.json`. Listede olmayan veya bilinmeyen lisans kırmızı. İstisna paket adı, tam sürüm, lisans ve gerekçe ister; MPL yalnız `devOnly` (gönderilmeyen geliştirme aracı) olabilir ve üretim bağımlılığı çıkarsa kırmızıdır. Lockfile'da olup bu platformda kurulmayan her paketin `exceptions` içinde adı, tam sürümü, lisansı ve gerekçesiyle bir girdisi olmalıdır (`lightningcss` platform derlemeleri için tek `family` girdisi); çıktı bunları tek tek listeler. Audit koştuğunda bu lisanslar registry'den (`pnpm view`) doğrulanır; alınamazsa kırmızıdır (registry yanıt vermezse kalan sorgular denenmez; registry'de olmayan bir sürüm yalnız o paketi kırmızı yapar). `packageManager` veya bir aracın sürümü yükseltildiğinde girdiler de güncellenir.
- **Bilinen açıklar:** `pnpm audit`, `high` ve `critical` kırmızı. Manifest, lockfile, `.npmrc`, lisans listesi veya istisna dosyası değiştiyse (ve aralık bütün geçmişse) koşar; koşmadığında çıktıda `audit NOT RUN` yazar. Registry'ye ulaşılamazsa kırmızıdır. Gecelik koşum `--audit` ile her zaman koşar. İstisna: `audit-exceptions.txt` içinde `<GHSA> <YYYY-AA-GG> <gerekçe>`; süresi geçen, 90 günden uzun veya artık raporda olmayan bir açığa ait satır kırmızıdır.
- **Çıktı:** URL içindeki kullanıcı bilgisi maskelenir; tam sürüm olmayan belirteç yazılmaz.
- **Rapor:** bağımlılık değiştiren commit'leri listeler, `chore(deps)` olmayanları işaretler (engellemez).
- **Paketlerin sunduğu agent "skill"leri onaylanmaz** (`pnpm approve…` çalıştırılmaz): bunlar paketten gelen ajan talimatlarıdır. Onay, klasörlerini `.claude/skills/` altına bağlar ve `pnpm-workspace.yaml`'a `permissions:` yazar; kapı kırmızı olur, ama bağlantılar silinene kadar o çalışma kopyasında kalır.

## SBOM

`pnpm sbom:generate` CycloneDX dosyasını `dist/sbom/ai-business-os.cdx.json` olarak yazar; yalnız `poc/`'un ihtiyaç duyduğu bileşenler (ve `poc/` paketleri) `scope: excluded` işaretlenir; boş, okunamayan veya `apps/*` üretim bağımlılıklarından biri eksik dosya kırmızıdır. CI `sbom` adlı artifact olarak yükler. İmzalı imaj SBOM'u H-12'dedir.

## Modül sınırını atlatan yüklemeler

`apps/**`, `packages/**`, `modules/**` içinde ESLint şunları reddeder: değişkenli `import()`/`require`, doğrudan çağrı dışında `require`, `node:module`/`vm`/`worker_threads`/`child_process`, `createRequire`, `getBuiltinModule`, `eval`, `new Function`, global `Worker`/`SharedWorker` (bir kütüphaneden gelen `Worker` sınıfı serbesttir; `globalThis`/`self`/`window`'dan parçalayarak almak ve bu nesnelere başka ad vermek de reddedilir). `require` adının dolaylı kullanımı ve `module` üyeleri CommonJS dosyalarında (`.cjs`, `.cts`) tümüyle, diğerlerinde yalnız yükleme biçimleriyle reddedilir. Bu dizinlerde `eslint-disable` yorumları **hiçbir kural için** çalışmaz (`noInlineConfig`); gerçek bir ihtiyaç `eslint.config.js` değişikliğiyle (kritik yol) karşılanır. Bu bir statik denetimdir, sandbox değildir: takma adla erişim (ör. `const p = process`) yakalanmayabilir. `boundaries` adımı ayrıca denetlenmeyen üretilmiş klasörlerde izlenen kaynak dosyayı reddeder.

## Yapılandırmayla yönlendirilen import

Sınır denetimi bir import'u yazılan ada ve workspace'e göre yargılar; yapılandırma ise aracın başka bir şey yüklemesini sağlayabilir, denetim yalnız vekili (stand-in) görür. `boundaries` adımındaki `boundaries:stand-ins` (`scripts/ci/import-stand-ins.ts`) bu yüzden her yapılandırmanın ne içerebileceğini kapalı listeyle söyler: `package.json` anahtarları, `exports` hedefleri (yalnız `./src/*.ts`, koşulsuz) ve betikler; `tsconfig` seçenekleri (`paths` yok); Vite, Vitest ve Playwright yapılandırmaları ise bütünüyle sabitlenmiştir (yorum ve girinti serbest; satır sonu sayılır). PostCSS yapılandırması reddedilir. Kök betiklerinde tırnak, `\`, `$`, ters tırnak ve kısa listede olmayan bayrak yoktur; gerekiyorsa betik bütünüyle sabitlenir. Yeni veya değişen yapılandırma kırmızıdır; yeni pin (`--print`) aynı PR'da eklenir ve kritik incelemede okunur. İstisna iki alias'tır: deneme düzeneğinin `#agent-sdk`'sı (yalnız `poc/runtime-a`) ve sızıntı kapısının liste testi. `overrides`, `npm:`/`link:`/`file:` ve `nodeOptions` bağımlılık politikasındadır. **Göremedikleri:** programatik Vite/Vitest sunucusu, Node `registerHooks` (koddaki dosya yolları [aşağıdadır](#dosya-yoluyla-yükleme)); sabitlenmiş yapılandırmanın içe aktardığı kod (ör. deneme girişini seçen `src/sdk.ts`); workflow, shell betiği, Dockerfile ve çalışma ortamındaki bayrak ve değişkenler; `patchedDependencies` ile veya kurulumdan sonra `node_modules` içinde değiştirilen paketler.

Kök betikler için de görmedikleri vardır: bir betik bayrağı bir dosyadan ya da başka bir komuttan alabilir (`xargs … < dosya`), ortamı bir dosyadan kurabilir veya koşarken bir yapılandırma yazabilir.

## Dosya yoluyla yükleme

`boundaries` adımında import'u dört denetim tutar; beşincisi eklenmez: `boundaries` kimin kimi kullanabileceğini, `boundaries:generated` okunmayan klasörlerde izlenen kaynağı, `boundaries:stand-ins` yapılandırmayı ve linkleri, `boundaries:paths` (`scripts/ci/import-paths.ts`) kodda ve sayfada yazılan yolu tutar. Sonuncusu `apps`, `packages`, `modules`, `poc` altında şunları reddeder:

- **Yol** (her biçimde `import`/`export … from`, sabit `import()`, `require`, `vi.mock`/`importActual`, `new URL(…, import.meta.url)`, `apps/web` HTML'inde script `src`'si): `node_modules` içine veya depo dışına çıkan (link üzerinden de), mutlak, `data:`/`file:`/`virtual:` gibi adres olan, `\`, boşluk, `?`, `#`, `%` taşıyan veya `coverage`/`.turbo` içine giden. `?url`, `?raw`, `?worker` kod çalıştırmasalar da kapalıdır; ilk ekran gerektirdiğinde açmak ayrı bir karardır.
- **Uzantı:** yerel dosya yalnız `.ts .tsx .mts .cts .js .jsx .mjs .cjs` ile içe aktarılır; veri olarak `apps/web` `.json`, `.css`, resim ve `.woff2`, diğer yerler yalnız `.json`.
- **Okunmayan kaynak:** `.es`, `.es6`, `.node`, `.wasm` ve büyük harfle yazılmış kod uzantısı tutulmaz; `node_modules` altına zorla eklenen dosya da. Diğer dosya türleri serbesttir.
- **HTML** (`apps/web`, `public/` hariç: o kopyalanır): satır içi script yoktur.

`import.meta.glob`'u `apps/web` ve `packages/contracts`'ta lint tutar (`web/no-build-env`).

**Göremedikleri:** adıyla yazılan bir paketin sınır denetiminin izlemediği biçimde yüklenmesi; dosyayı import etmeden okuyup çalıştıran kod (`process.dlopen`, `ssrLoadModule`); CSS (`@import`, `url()`: kod çalıştırmaz); `scripts/` ve kök dosyaları. Bilerek aldatma (`vi`'ye başka ad verip `importActual`, sunucu testinde `import.meta.glob`, `@jsxImportSource` yorumu, değişkenden kurulan `new URL`) incelemenin işidir: kazayla yazılmaz ve farkta görünür, her yazım biçimini kovalayan denetim ise büyür.

## Tenant kapısını atlatan kod

Tenant verisine tek yol `withTenantTx`'tir ([packages/db/README.md](../../packages/db/README.md)). İki denetim bunu korur; ikisinin de kırmızı durumları testtedir (`boundaries.test.ts`, `tenant-gate-lint.test.ts`).

- **Sınır (`boundaries`):** `@aibos/db/bootstrap` yalnız `apps/server`, `identity`, `platform`, `events`, `testing` ve test dosyalarından (`db-bootstrap-restricted`); sızıntı kapısının ham yürütücüsü yalnız `packages/testing` içinden (`leak-gate-restricted`). Üretim kodu, paketlerin `test/` dizinindeki yardımcıları da içe aktaramaz.
- **Elden ele geçirme:** izinli bir paket `createDb` ve `issueTenantContext`'i yalnız **çağırabilir**; yeniden dışa aktarmak, başka ada, nesneye veya argümana koymak lint'te reddedilir. `bootstrap-exports.test.ts` ayrıca her paketin genel girişini TypeScript tipleriyle okur.
- **ESLint**, `packages/db` dışındaki `apps/**`, `packages/**`, `modules/**` için: `pg` ve türevleri (pg-boss hariç) içe aktarılamaz; `kysely`'den değer olarak yalnız `sql` ve `kysely/helpers/*` alınır (tipler serbest). `packages/testing` de muaf tutularak: metinde `set_config`, `SET LOCAL/ROLE/SESSION`, `app.tenant_id` bulunamaz; `sql.raw`, `sql.lit`, `sql`'e başka ad vermek, `executeQuery`, `getExecutor` ve sabit bir eşlemeden gelmeyen tablo, sütun veya fonksiyon adı (Kysely'nin `eb.fn(…)` ve `fn.agg(…)` biçimleri, parametreden veya değişkene parçalanarak alınan `fn`; `fn` adlı sıradan bir callback serbesttir, `nesne.fn(değer)` değildir) reddedilir. Lint atlatılabilir; asıl korumalar çalışma anında ve veritabanındadır. İstisna gerekiyorsa `eslint.config.js` içinde dar ve adıyla yazılır (kritik yol).

## Kalan riskler (tedarik zinciri kapıları)

- Tarama push'tan sonra koşar: sızan sır artık herkese açıktır; silmek yetmez, **iptal edilip yenilenmelidir**.
- İzin listesi değerin SHA-256 özetini yayımlar; kısa bir parolanın özeti tahmin edilebilir. Listeye eklemeden önce değeri iptal edin.
- Kodlanmış, bölünmüş veya sıkıştırılmış sırlar kaçabilir.
- Bir paket lisansını yanlış beyan edebilir.
- Sonradan yayımlanan açıkları yalnız gecelik koşum görür; o da iş akışı varsayılan dala ulaşınca başlar.
- Depo sahibi GitHub'ın kendi secret scanning ve push protection ayarlarını depo ayarlarından açmalıdır.

## İstisnaları kim onaylar

Kurallar, izin listeleri, istisna dosyaları ve kapı betikleri `scripts/ci/**` altındadır, yani kritik yoldur (her değişiklik `test-tamper`'da `gate-file` bulgusudur): değişiklik ayrı güvenlik incelemesi ister ve `main`'e yalnız depo sahibinin `owner-approved` etiketiyle geçer. PR'da kapılar **PR'ın kendi** betik ve kural dosyalarıyla koşar: bir PR kendi kapısını değiştirebilir; kapı dosyalarının kritik yol olmasının nedeni budur.

## Kurtarma

Koruyucu betiklerin adını veya argümanlarını değiştirmek onay yolunu kilitlemez: her koşucu kendi dosyalarıyla karar verir, yeni ad hedef dalda olmadığı için onay ister ve tek terfide geçer (testle kanıtlı: `promotion-guard.test.ts`). Kilit, hedef daldaki koruyucunun **kendisi çöküyorsa** oluşur. O durumda yalnız depo sahibi şu adımları izler:

1. `gate`'in yeşil ve incelemelerin temiz olduğunu kontrol eder.
2. `main`'in zorunlu kontrollerinden yalnız `promotion-guard`'ı çıkarır.
3. Yalnız o bir PR'ı birleştirir.
4. Kontrolü hemen geri koyar ve sonraki PR'da göründüğünü doğrular.

### Disk bağımlılığı ve bellekteki veri dizini (H-18)

**Ölçülen (GitHub; iki koşum, aynı içerik, 2026-12-23):** `db-tests (other-suites)` işi PR #28 koşumunda 13 dk 30 s, birleşme sonrası koşumda 5 dk 52 s sürdü. Komut komut: paketler ve server 3 dk 12 s / 2 dk 42 s, `scripts` 5 dk 12 s / 1 dk 44 s, `poc` 3 dk 49 s / 42 s. `events` ve `server` paketleri yakın sürdü (72,6 / 66,9 s ve 75,7 / 70,2 s); en çok veritabanı oluşturan testler uzadı (`check-migrations.db.test.ts` 312 / 82,6 s, `proposals.db.test.ts` 153,9 / 20,8 s, `tool-executor.db.test.ts` 97,9 / 11,6 s), ötekiler yaklaşık 1,3–3,4 kat.

**Çıkarım (loglar kanıtlamaz):** yavaş koşucuda disk yazmaları yavaştı.

**Ölçülen (yerel, dört çekirdek, başka işlerle yüklü; her satır tek koşum):**

| Koşul | volume | tmpfs |
|---|---|---|
| disk sınırsız, `check-migrations` (üç koşum, yük 3–21) | 55, 101, 104 s | 61, 97, 108 s |
| disk sınırsız, `poc` (üç koşum, aynı yük) | 73, 133, 162 s | 112, 92, 108 s |
| diske yazma sınırı 100 IOPS, `check-migrations` / `poc` | 590 s'de bitmedi / ölçülmedi | 56 s / 66 s |
| diske yazma sınırı 150 IOPS, `db:check contract phase` (12 durum, sırayla; iki koşum) | 66 ve 70 s | ölçülmedi |

İlk ve üçüncü satırdaki `check-migrations` süreleri, sonradan geri alınan eşzamanlı sürümle ölçüldü; birleşen sıralı sürüm bu makinede 135–158 s sürer. Üçüncü satırın gösterdiği, tmpfs'in yazma sınırından etkilenmemesidir.

Bu makinenin kök diski `nobarrier` ile bağlıdır, yani yerelde `fsync` neredeyse bedavadır ve sınırsız koşumlarda fark beklenmez. Sınır (`device_write_iops`) yavaş diski taklit eder: `pg_test_fsync` ile bir `fdatasync` 68 µs'den 11,7 ms'ye çıkar. tmpfs bu sınırdan etkilenmez. Sınır, GitHub koşucusunun modeli değildir. Ayarların tamamı (`pg_settings`, 400 satır) iki düzende aynıdır. Veri dizininin ölçülen en büyük hâli **185 MB** (`du`, 2 saniyede bir; `db-tests` parçaları, `db-check`, `db-leak` `catalog-and-behaviour` ve `mutation-1`); sınır 4 GB, koşucu belleği 16 GB.

**`check-migrations.db.test.ts`** süresi depodaki migration sayısıyla **büyümez**: her durum kendi sentetik deposunu ve fixture migration'larını kullanır; süre durum sayısıyla büyür. Durumları eşzamanlı koşmak denendi ve alınmadı: iş toplamda kısalmadı, yanında koşan `event-worker.db.test.ts` ise artan yük altında bilerek eklenen bir hatayı 16 koşumun 5'inde kaçırdı.

**GitHub'da, bellekteki dizinle (PR #30, tek koşum, olağan hızda bir koşucu):** `other-suites` 5 dk 55 s (önceki olağan koşumlar 5 dk 52 s ve 6 dk 25 s). Yavaş diskli bir koşucu bu düzenle henüz görülmedi.

**Parçalar (H-20).** `next`'in 1b3a386 koşumunda (2026-12-24, tek koşum) `other-suites` 8 dk 17 s sürdü (o koşucu genel olarak da yavaştı: `check-migrations` 148 s, PR #32 koşumunda 83 s): `scripts` komutu 166 s, `poc` komutu 95 s, paketler ve sunucu 203 s, kalanı kurulum. Bu yüzden `scripts` ve `poc` kendi parçalarını aldı. Adı yazılı komut `package.json`'daki metinle birebir aynı olmalıdır; `test:db` içinde değişirse parçalar kırmızıdır. Matrix'ten eksilen veritabanı parçasını yapı testleri (`workflow.test.ts`, `test-distribution.test.ts`) `ci-selftest` işinde kırmızı yapar.

## Yerelde çalıştırma

Taze bir klonda ilk `pnpm test`, sabit sürümlü gitleaks arşivini github.com'dan indirir (SHA-256 ile doğrulanır, `node_modules/.cache/gitleaks/` altında kalır). Ağ yoksa arşivi başka bir yerden getirip `GITLEAKS_ARCHIVE=<yol>` verin; özet yine doğrulanır.


```sh
pnpm install --frozen-lockfile     # önce: pnpm run kendiliğinden kurmaz
pnpm gate                          # tüm adımlar
bash scripts/ci/gate.sh lint format   # seçili adımlar
```

Veritabanı adımı Docker ister; `GATE_DB=1 pnpm gate` ile veya `bash scripts/ci/gate.sh db` ile koşar (karşılaştırma tabanı `DB_CHECK_BASE`, varsayılan `origin/next`).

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
