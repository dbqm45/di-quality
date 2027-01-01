# DI Quality

Usługa DI Quality w Delivery Intelligence Suite: wyniki testów i raporty projektów organizacji, za logowaniem suity.
Narzędzie wiersza poleceń, które te testy uruchamia (`qa`), żyje w `dbqm45/qa-platform`; plan usługi to
`docs/plan-quality-service.pl.md` tam (kroki Q0–Q4, decyzje Q-1…Q-7). Repo powstało z `dbqm45/di-service-template`
0.1.5 i dziedziczy jego zasady (`CLAUDE.md`).

Stos wg decyzji DA4: **TypeScript + Fastify + Postgres**, Node uruchamia TypeScript wprost (type stripping, Node ≥
22.18), bez kroku budowania. Na serwerze suity działa z `dbqm45/di-deploy` (obraz `ghcr.io/dbqm45/di-quality`).

## Co jest w wersji 0.1.5 (kroki Q1–Q4)

| Część | Pliki | Co daje |
|---|---|---|
| Logowanie w przeglądarce | `src/web/routes.ts`, `src/web/sessions.ts`, `migrations/001_sessions.sql` | `GET /login` → usługa tożsamości suity (klient poufny `di-quality`, code flow z PKCE, zakres `openid profile organization:*`, bez e-maila — DI3), `GET /callback` sprawdza token dostępu weryfikatorem szablonu; wejdzie tylko osoba (nigdy agent ani konto usługowe) i tylko do organizacji, w których token daje jej rolę DI Quality (`viewer`, `editor`, `admin`); sesja w bazie (tylko SHA-256 ciasteczka `dq_session`, 12 godzin), wylogowanie `POST /logout` z tokenem formularza i z tego originu |
| Bieżąca organizacja | `src/web/sessions.ts` (`currentOrg()`), `src/web/routes.ts` (`inOrg()`), `migrations/004_session_organization.sql` | osoba z rolami w kilku organizacjach pracuje w jednej naraz i zmienia ją w pasku górnym (`POST /organization`, token formularza i origin); po zalogowaniu pierwsza alfabetycznie, wybór trwa do końca sesji; każda strona i formularz bierze rolę z bieżącej; adres innej jej organizacji daje 409 z przyciskiem „Switch to …” i bez danych, organizacji bez roli 404; z jedną organizacją przełącznika nie ma |
| Strony | `src/web/pages.ts`, `src/web/assets.ts`, `src/web/assets/quality.css` | powłoka suity (`dis-shell`: panel boczny z organizacją i osobą, pasek z okruszkami), strona logowania, odmowy, pusta lista projektów `GET /o/<organizacja>`; bez skryptów, CSP `default-src 'none'`, arkusz, czcionki Inter i znaki aplikacji z `/assets/` |
| Wygląd suity | `src/web/design/`, `tools/design-pin.json`, `tools/sync-design.ts` | przypięta kopia `design/` z `dbqm45/di-contract` (tokeny, klasy `dis-*`, ikony, znaki, czcionki), sprawdzana w CI (`npm run design:check`) |
| Przełącznik aplikacji | `src/web/suite-apps.ts` | aplikacje osoby w organizacji z usługi tożsamości (`GET /api/suite/applications`, kontrakt 0.38.0) tokenem `client_credentials` klienta `di-quality` (rola `di-identity:applications-reader`); 5 minut w pamięci, błąd minutę, nigdy nie przerywa strony |
| Projekty | `src/web/routes.ts`, `src/web/pages.ts`, `src/quality/store.ts`, `migrations/002_projects.sql` | lista projektów organizacji `GET /o/<organizacja>` z liczbą przebiegów i czasem ostatniego; nowy projekt (nazwa i identyfikator równy `project.id` z `qa.yaml`) zakłada edytor albo administrator; strona projektu `GET /o/<organizacja>/p/<projekt>`; usuwa go tylko administrator, wpisując nazwę (z przebiegami i tokenami) |
| Pierwsze kroki | `src/web/pages.ts` (`projectsBody()`, `projectGuide()`) | pusta lista projektów to przewodnik „Get started” w trzech krokach (projekt, sposób wysyłki, `qa test`), z formularzem nowego projektu w pierwszym kroku; strona projektu bez przebiegów ma na górze listę kontrolną ze stanem każdego kroku (Done/Next/Optional) i gotowe fragmenty do skopiowania z id projektu i adresem usługi: `qa.yaml`, z laptopa `qa login` i `qa test` bez tokenu (`QA_SUITE_ISSUER`, `QA_QUALITY_URL`, w razie potrzeby `QA_QUALITY_ORG`), z CI krok GitHub Actions (`qa-test` z `quality-url`/`quality-token`) i tagi `@KLUCZ`/`@KLUCZ:AC-n`; znika po pierwszym przebiegu |
| Tokeny wysyłki | `src/quality/model.ts`, strona projektu | token `dqu_…` na 30, 90 albo 365 dni (domyślnie 365, bez „nigdy”), pokazany raz razem z wartościami `QA_QUALITY_URL` i `QA_QUALITY_TOKEN`; w bazie tylko SHA-256; najwyżej 10 działających na projekt; odwołanie jednym przyciskiem; historia zmian projektu na jego stronie |
| Przyjmowanie przebiegów | `src/quality/api.ts`, `src/quality/model.ts` | `POST /api/v1/executions` z `Authorization: Bearer` i jednym z dwóch poświadczeń, sprawdzanym przed odczytem treści: tokenem wysyłki `dqu_…` (CI; projekt wynika z tokenu, a `execution.project_id` musi się z nim zgadzać) albo tokenem dostępu osoby z `qa login` (klient `di-quality-cli`, odbiorca `di-quality`; tylko osoba, nigdy agent ani konto usługowe; projekt z `execution.project_id` w organizacji, w której osoba ma rolę `editor` albo `admin`; token osoby działa w jednej organizacji: gdy daje rolę `editor` albo `admin` w kilku, 409 z podpowiedzią `qa login --organization <alias>`, a nagłówek `X-Quality-Organization` niczego nie wybiera; osoba jest w polu „kto uruchomił” i w historii projektu); treść `{ results, report_html, junit_xml?, context? }` do 20 MB; `results` to `results.json` z `qa` (`schema_version` 1, inna wersja → 422); `201 { url, flaky }` dla nowego przebiegu (`flaky`: nieudane przypadki tego przebiegu, które wcześniejsze przebiegi już pokazały jako niestabilne, niżej „Zaufanie do testów”), `200` dla ponownej wysyłki tego samego id (zastępuje poprzednią); limit 60 żądań naraz, potem 1/s na token albo osobę (429 z `Retry-After`); tagi `@KLUCZ:AC-n` wypełniają wyniki kryteriów akceptacji |
| Model organizacji dla `qa` | `src/quality/model-api.ts`, `src/quality/model-gateway.ts` | `GET /api/v1/model` z tymi samymi poświadczeniami co wysyłka (token wysyłki: organizacja projektu; osoba z `qa login`: jedyna organizacja, w której ma rolę `editor` albo `admin`, przy kilku 409 z podpowiedzią `qa login --organization`; agent i konto usługowe 403) oddaje połączenie organizacji z jej bramką modeli (kontrakt `model-connection`, AN14), które DI Quality czyta z usługi tożsamości (`GET /api/suite/model-connection`, rola `di-identity:model-connection-reader`; 5 minut w pamięci, błąd minutę, najwyżej 5 s); przy `auth: suite_token` dokłada krótki token klienta `di-quality-model` (bez ról, co najmniej 150 s ważności), poproszony z zakresem `model-gateway-<alias>` tej organizacji i trzymany osobno dla każdej: odbiorca `di-model-gateway:<alias>` (do kroku 8f planu `docs/plan-model-wielu-firm.md` w `dbqm45/di-identity` także wspólny `di-model-gateway`); organizacja bez zakresu dostaje 503 i żadnego tokenu, przy `app_key` `qa` używa własnego klucza `QA_AI_GATEWAY_KEY`; brak połączenia to 404 (wtedy `qa --assist` idzie dotychczasową drogą), usługa tożsamości niedostępna albo brak sekretu klienta to 503 z `Retry-After`; zawsze `cache-control: no-store`, 10 żądań naraz, potem jedno na 6 s; treść historyjek nigdy nie przechodzi przez DI Quality |
| Przebiegi | `src/web/routes.ts`, `src/web/pages.ts`, `src/quality/model.ts` (`runDetails()`) | na stronie projektu lista przebiegów: najnowszy zakończony pierwszy, po 50 na stronę („Older runs”/„Newer runs”, `?page=`), filtr środowiska (`?env=`, gdy jest więcej niż jedno); wynik jako pigułka, scenariusz, środowisko, liczby przypadków, commit i zmiana, kto uruchomił, kiedy skończył i jak długo trwał; strona przebiegu `GET /o/<organizacja>/p/<projekt>/e/<id>` (ten adres zwraca API w `201 { url }`): podsumowanie, przypadki testowe z komunikatem błędu, kryteria akceptacji z tagów `@KLUCZ:AC-n`, pobranie `results.json` i `junit.xml`, „Open report”; repozytorium i commit jako tekst, bez odnośników poza usługę |
| Raport | `src/web/routes.ts` (`REPORT_CSP`) | `…/e/<id>/report.html` taki, jak przyszedł z `qa`, jako osobna strona (nie ramka), tylko po zalogowaniu z rolą w organizacji; nagłówki: CSP `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox` (żaden skrypt, żadne żądanie poza obrazami i czcionkami wbudowanymi w plik), `nosniff`, `no-referrer`, `cache-control: private, no-store`, bez ustawiania ciasteczek; `results.json` i `junit.xml` z `content-disposition: attachment`. Dowody (zrzuty ekranu, ślady) nie są wysyłane, więc odnośniki do nich w raporcie prowadzą donikąd — strona przebiegu to mówi |
| Historyjki i kryteria | `src/quality/definition.ts`, `src/quality/coverage.ts`, `src/suite-service.ts`, `migrations/003_definition_workspace.sql` | na stronie projektu sekcja „Stories”: klucze, które nazywają przebiegi (tagi `@KLUCZ`/`@KLUCZ:AC-n` i `context.items`), z liczbą przebiegów i czasem ostatniego; strona historyjki `GET /o/<organizacja>/p/<projekt>/s/<KLUCZ>`: tytuł, typ i kryteria akceptacji z DI Definition (`GET /api/suite/criteria`, token `client_credentials` klienta `di-quality` z rolą `di-definition:items-reader`; 5 minut w pamięci, błąd minutę, najwyżej 5 s), a przy każdym kryterium wynik w każdym środowisku z najnowszego przebiegu, który je nazywa: Passed, Failed (gdy któryś przypadek nie przeszedł), No test; przypadki pominięte się nie liczą; kryterium z tagów, którego DI Definition nie zna, ma znacznik „Unknown criterion”; bez DI Definition (brak `DEFINITION_URL`, historyjka nieznana albo usługa niedostępna) strona pokazuje kryteria z samych tagów z uwagą, skąd są, i nigdy nie przestaje działać; kryteria na stronie przebiegu prowadzą do strony historyjki; obszar roboczy DI Definition projektu (domyślnie `default`) zmienia edytor na stronie projektu; organizacja inna niż organizacja suity DI Definition czyta kryteria własnym tokenem kryteriów (`dit_…`, Settings → Organization tokens w DI Definition), który admin DI Quality wkleja na stronie organizacji: zaszyfrowany kluczem `QUALITY_TOKEN_KEY` (`src/quality/sealed.ts`, `migrations/005_definition_token.sql`), nigdy nie pokazywany ani logowany; odrzucony przez DI Definition daje na stronie historyjki uwagę, że trzeba wystawić nowy |
| Zaufanie do testów (DV8, dane i reguły) | `src/quality/trust.ts`, `src/quality/store.ts` (`trustData()`), `migrations/006_test_results.sql` | każdy przypadek każdego przebiegu w tabeli `test_results` (wynik, klasa porażki, czas, skrót kroków z `fingerprint.test_cases`; repozytorium, commit, środowisko i chwila wysyłki z przebiegu; idzie razem z nim), przy wdrożeniu jednorazowo uzupełnione z zapisanych `results.json`; reguły bez statystyki i bez modelu, w oknie 30 dni ([plan](https://github.com/dbqm45/pdi/blob/main/docs/plan-dv8-zaufanie-do-testow.md), decyzje 2–4 i 8): przypadek niestabilny, gdy ten sam przypadek z tym samym skrótem kroków na tym samym commicie i w tym samym środowisku dał i `passed`, i `failed`/`error` (porażka `environment_error` albo `dependency_error` się nie liczy, przebieg bez commita i przypadek bez skrótu niczego nie dowodzą), z dwoma przebiegami jako dowodem; liczby zaufania per środowisko (przebiegi z wiarygodnym wynikiem, niestabilne przypadki, porażki według klasy, przerwane przypadki); propozycje testów zbędnych (przerwany we wszystkich co najmniej 5 przebiegach albo ten sam skrót kroków pod dwiema nazwami) i najwolniejsze przypadki, które nigdy nie padły, jako koszt; nic nie jest wyłączane ani usuwane |
| Zaufanie do testów (DV8, strony) | `src/web/routes.ts` (`/o/<org>/p/<projekt>/trust`, `/t/<przypadek>`, `/trust/ignore`, `/trust/restore`), `src/web/pages.ts` (`trustBody()`, `testCaseBody()`), `migrations/007_trust_ignores.sql` | strona „Test trust” projektu (przycisk na stronie projektu): liczby per środowisko, lista niestabilnych przypadków z dwoma przebiegami jako dowodem (commit, przebieg z `passed` i przebieg z porażką i jej klasą), propozycje testów zbędnych z „Ignore” dla `editor`/`admin` (powód 1–200 znaków; kto, kiedy i dlaczego w tabeli `trust_ignores` i w historii projektu; „List again” przywraca propozycję; zignorować można tylko to, co reguła teraz proponuje) i najwolniejsze przypadki, które nigdy nie padły, jako koszt, nie werdykt; strona przypadku testowego (identyfikator przypadku na stronie przebiegu prowadzi do niej): przebiegi, które go mają (najnowsze 50, wynik, środowisko, commit, skrót kroków, czas), i jego oznaczenia niestabilności z dowodem — tu prowadzi „Known flaky” w DI Decision (decyzja 6) |
| Retencja | `src/quality/retention.ts` | raz na dobę (pierwszy raz minutę po starcie, pod blokadą doradczą Postgresa) usuwa przebiegi starsze niż `QUALITY_RETENTION_DAYS` (domyślnie 90, 7–730), zawsze zostawiając najnowszy przebieg każdego projektu w każdym środowisku |
| API | `src/app.ts` | `GET /health` (wersja i stan bazy), `GET /api/me` (token suity); ochrona tras z szablonu: `requireIdentity`, `requireRoleIn`, `requireHuman`, `requireService` |
| Kontrakt | `contract/`, `tools/contract-pin.json` | przypięta kopia `dbqm45/di-contract` 0.48.0 |
| Testy | `test/`, `browser-test/` | `node:test` z fałszywą usługą tożsamości; strony w Chromium z axe-core (WCAG 2.2 AA), bez przewijania w bok na telefonie, zrzuty ekranu jako artefakt CI |

Wysyłkę z `qa test` i `qa rerun` (`QA_QUALITY_URL`, `QA_QUALITY_TOKEN`) daje
`qa` 0.2.3 z `dbqm45/qa-platform`; od 0.2.4 `qa` podaje adres strony przebiegu jako `report_url` w zdarzeniu
`tests.completed` do DI Decision; od 0.2.5 bez `QA_QUALITY_TOKEN` wysyła przebieg w imieniu osoby zalogowanej przez
`qa login`.

Zaufanie do testów w suicie (DV8, [plan](https://github.com/dbqm45/pdi/blob/main/docs/plan-dv8-zaufanie-do-testow.md)):
od `qa` 0.3.4 listę `flaky` z odpowiedzi na wysyłkę `qa` przenosi do `tests.completed` jako `failures[].flaky: true`
(kontrakt 0.47.0) i wypisuje linię `quality: known flaky …`; DI Decision od `sha-9101742` pokazuje przy wyniku testów na
bramce „Known flaky” z odnośnikiem do strony przypadku tutaj (`/o/<org>/p/<projekt>/t/<przypadek>`, adres z
`report_url`). Bez odpowiedzi DI Quality pola nie ma. Test regresji po incydencie dostaje tag `@INC-n` jak tag
historyjki; `qa` wpisuje klucz do `items`, a DI Decision uznaje incydent za pokryty po wyniku `passed` z tym kluczem.
DI Quality incydentów nie przechowuje (decyzja 7 planu).

## Uruchomienie lokalne

Potrzebny jest Postgres i lokalna usługa tożsamości (`dbqm45/di-identity`, realm `suite` na porcie 8180) z klientem
`di-quality`, którego adres powrotu obejmuje `http://localhost:3000/callback`.

```sh
npm ci
cp .env.example .env          # OIDC_ISSUER, OIDC_CLIENT_SECRET, PUBLIC_URL=http://localhost:3000
docker run -d --name pg -e POSTGRES_USER=app -e POSTGRES_PASSWORD=app -p 5432:5432 postgres:16-alpine
npm start                     # migracje przy starcie, potem http://localhost:3000/
```

Testy: `npm test` (test bazy uruchamia się, gdy ustawione jest `TEST_DATABASE_URL`), typy: `npm run typecheck`,
strony w przeglądarce: `npm ci --prefix browser-test && npm test --prefix browser-test` (`CHROMIUM_PATH` wskazuje
lokalną przeglądarkę).

## Wdrożenie

Na serwerze suity usługę uruchamia `dbqm45/di-deploy`: obraz z tagiem `DI_QUALITY_TAG`, domena `QUALITY_DOMAIN`,
własna rola w Postgresie, `env/quality.env` (`DEFINITION_URL` z adresem DI Definition, `QUALITY_TOKEN_KEY` do tokenów kryteriów organizacji,
opcjonalnie `QUALITY_RETENTION_DAYS`). W DI Identity klient `di-quality` dostaje adres powrotu (`REDIRECT_DI_QUALITY`), adres
strony do przełącznika (`APP_URL_DI_QUALITY`) i role `di-identity:applications-reader` oraz
`di-definition:items-reader` oraz `di-identity:model-connection-reader` dla swojego konta usługowego, a klient bramki modeli `di-quality-model` daje sekret `SUITE_MODEL_CLIENT_SECRET` (bez niego `GET /api/v1/model` przy bramce z `suite_token` odpowiada 503). Wysyłka z `qa login` wymaga
`OIDC_AUTHORIZED_PARTIES=di-quality-cli` (publiczny klient `qa` w DI Identity, odbiorca `di-quality`); DI Definition wpuszcza je na `/api/suite/criteria`
(`CI_SUITE_CRITERIA_CLIENTS`, domyślnie `di-quality`). `compose.yaml` i `Caddyfile` w tym repo służą do
uruchomienia usługi osobno na jednej maszynie.

### Usunięcie organizacji

Usunięcie organizacji suity (krok 4 planu `docs/plan-usuwanie-organizacji.md` w dbqm45/pdi) wykonuje tylko operator
suity, w kontenerze usługi, po zamrożeniu organizacji w DI Identity (`org freeze`):

```bash
node src/db/delete-organization-cli.ts acme --dry-run          # same liczby
node src/db/delete-organization-cli.ts acme --confirm acme
```

Polecenie usuwa projekty organizacji razem z tokenami wysyłki (`dqu_…` przestają działać), przebiegami, plikami,
wynikami, historią i odrzuconymi propozycjami, a także jej token DI Definition. Sesja z rolami tylko w tej organizacji
się kończy, a sesja z rolami także gdzie indziej traci tylko tę organizację. Polecenie wypisuje jedną linię JSON
z liczbami (bez nazw i danych), odmawia organizacji domyślnej (`SUITE_ORGANIZATION` musi być ustawione) i można je
uruchomić ponownie. Kody wyjścia: 0 gotowe, 2 odmowa.

## Czego wersja 0.1.5 nie robi (świadomie)

- Nie przechowuje dowodów (zrzutów ekranu, śladów Playwrighta): w raporcie widać ich opis, ale nie same pliki.
- Nie usuwa pojedynczych przebiegów ręcznie: znikają z retencją albo z całym projektem.
- Nie wysyła wyników kryteriów do DI Definition: widok wyników kryteriów jest w DI Quality (strona historyjki);
  odczyt tych wyników przez DI Definition (Q4-6) przyjdzie po pilocie.
- Tokenów wysyłki nie da się przedłużyć: po wygaśnięciu tworzy się nowy (dlatego brak opcji „nigdy”).
- Logowanie w toku (stan i weryfikator PKCE) trzyma w pamięci procesu: usługa działa w jednej instancji; restart
  w trakcie logowania wymaga ponownego kliknięcia „Sign in”.
- Niestabilnych testów nie wyłącza, nie powtarza i nie usuwa, a niestabilność nie blokuje bramki w DI Decision:
  „Test trust” tylko pokazuje dowody i propozycje (DV8, decyzja 6; blokowanie po zebraniu danych).
- Nie odbiera zdarzeń suity: przyjmowanie podpisanych zdarzeń z szablonu usunięto, bo DI Quality nie ma ich jeszcze
  w kontrakcie jako odbiorca; wróci, gdy będzie potrzebne.
