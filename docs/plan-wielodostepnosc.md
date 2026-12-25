# Plan: wiele organizacji w DI Quality

Etap 1, punkt 6 planu pilotu (dbqm45/pdi `docs/plan-pilot-uzytkownikow.md`, decyzja 5): jedna instalacja suity, wiele
firm, żadna nie widzi danych innej. Każdy krok to osobny PR po sygnale właściciela, najpierw test, potem kod.

Stan: 2026-12-24, sprawdzone na `9f2c80c` (0.1.6) i `dbqm45/qa-platform` `1d75029` (0.2.10).

## Cel

- Każdy projekt, token wysyłki, przebieg i raport należy do jednej organizacji suity.
- Organizacja pochodzi tylko z podpisanego tokenu suity albo z poświadczenia związanego z jedną organizacją. Treść
  żądania, nagłówek ani adres nigdy nie dają do niej dostępu.
- Osoba z rolami w kilku organizacjach pracuje w jednej naraz i przełącza się obok menu suity. Każde sprawdzenie używa
  roli w bieżącej organizacji.
- Z jedną organizacją wszystko działa jak dziś.
- Logi nie zawierają danych innej organizacji.

## Co już jest

| Zasada | Gdzie | Test, który to pokazuje |
|---|---|---|
| Projekt ma organizację (`NOT NULL`), identyfikator jest jeden w organizacji; tokeny, przebiegi, pliki, kryteria i historia należą do projektu (klucze obce) | `migrations/002_projects.sql` | `db.test.ts`: „the Postgres store keeps the rules” |
| Role per organizacja z podpisanego tokenu, nigdy role z całego realmu | `src/auth/oidc.ts` (`rolesIn()`) | `oidc.test.ts`: „roles per organization come from…”, „realm-wide roles never count…” |
| Sesja zna tylko organizacje, w których osoba ma rolę DI Quality; inna to 404 | `src/web/routes.ts` (`inOrg()`) | `web.test.ts`: „a person signs in and lands on…”; `projects-web.test.ts`: „another organization's projects are not there…” |
| Strony, przebiegi i pliki szukają projektu po organizacji i identyfikatorze, a reszty po numerze znalezionego projektu | `src/web/routes.ts`, `src/quality/store.ts` | `projects-web.test.ts`: „another organization's runs and reports are 404, even with the same project and run ids” |
| Token wysyłki `dqu_…` wyznacza projekt, a przez niego organizację | `src/quality/api.ts` (`tokenGrant()`) | `quality-api.test.ts`: „the token decides the project…” |
| Kryteria z DI Definition w organizacji projektu; odpowiedź dla innej organizacji jest odrzucana, pamięć podręczna osobna | `src/quality/definition.ts` | `projects-web.test.ts`: „each organization asks DI Definition for its own stories…”; `definition.test.ts`: „another organization or workspace is asked on its own…”, „an answer is checked against what was asked…” |
| Połączenie z modelem w organizacji poświadczenia | `src/quality/model-api.ts`, `src/quality/model-gateway.ts` | `model-api.test.ts`: „a project's upload token gets its organization's connection…”, „an answer outside the contract is a 503: another organization…” |

Istniejące dane mają już organizację, więc nie trzeba ich migrować.

## Czego brakuje

1. **Bieżąca organizacja.** Wyznacza ją adres `/o/<org>`. Sesja osoby z rolami w `acme` i `globex` otwiera obie bez
   przełączania; odnośniki do pozostałych są w menu bocznym.
2. **Token z `qa login`.** `qa` prosi o `organization:*`, więc token niesie wszystkie organizacje osoby. Gdy identyfikator
   projektu jest w kilku, wybiera nagłówek `X-Quality-Organization` (`QA_QUALITY_ORG`). Tak samo działa
   `GET /api/v1/model`.
3. **Logi.** Fastify zapisuje pełny adres żądania. Próba wejścia na cudzy projekt zostawia w logu organizację i
   identyfikator z adresu, a powrót z logowania jednorazowy `code`.
4. **Test izolacji.** Są pojedyncze przypadki, prawie wszystkie na magazynie w pamięci. Nie ma testu, który obejmuje
   wszystkie trasy na Postgresie i nie przepuści nowej, nieopisanej trasy.

## Decyzje

Rekomendacje 1–3 przedstawione właścicielowi 2026-12-24; przyjęcie tego PR-a je zatwierdza.

1. **Adresy stron zostają (`/o/<org>/…`), ale nie dają dostępu.** Linki do przebiegów są już w CI i w DI Decision.
   Strona działa tylko, gdy organizacja z adresu jest bieżącą. Gdy osoba ma rolę w tej z adresu, ale pracuje w innej,
   dostaje stronę z przyciskiem „Switch to <organizacja>”, bez danych projektu i bez mówienia, czy on istnieje. Gdy
   roli nie ma: 404, jak przy organizacji, która nie istnieje.
2. **Token osoby działa w jednej organizacji.** Liczą się organizacje z tokenu, w których osoba jest `editor` albo
   `admin`. Dokładnie jedna: działa jak dziś, także ze starszym `qa`. Kilka: 409 z podpowiedzią
   `qa login --organization <alias>`.
3. **Po zalogowaniu bieżąca jest pierwsza organizacja alfabetycznie**, jak dziś. Wybór trwa do końca sesji.
4. **Przełączenie to formularz** (`POST /organization`, token formularza i origin jak w innych). Nazwa z formularza jest
   tylko wyborem spośród organizacji zapisanych w sesji z podpisanego tokenu; każda inna to 404.
5. **Bez RLS w Postgresie.** Usługa ma jedno miejsce zapytań (`store.ts`), a każda trasa zaczyna od projektu w
   organizacji. Pilnuje tego test z kroku 2.

## Kroki

1. **Ten plan.** Bez zmian w kodzie.
2. **Test izolacji w CI** (`test/isolation.test.ts`, z `TEST_DATABASE_URL`, który CI już ustawia).
   - Organizacje A i B mają projekt o tym samym identyfikatorze i przebieg o tym samym `id`, z różną treścią.
   - Osoba i token A nie mogą w B: wylistować, odczytać po identyfikatorze, wysłać, filtrować ani pobrać plików,
     zmienić ustawień, utworzyć i unieważnić tokenu, usunąć projektu. Po próbach dane B są bez zmian.
   - DI Quality nie ma wyszukiwarki: „search” to filtr przebiegów (`?env=`, `?page=`) i historyjki, „export” to
     `report.html`, `results.json` i `junit.xml`.
   - Lista wszystkich tras aplikacji jest porównana z listą w teście; trasa bez wpisu go oblewa.
   - Ten sam przebieg z jedną organizacją działa jak dziś.
   - Zrobione 2026-12-24: `test/isolation.test.ts`, próby w obie strony, także przez osobę, która należy do drugiej
     organizacji bez roli DI Quality. Luk nie znalazł, więc kod usługi się nie zmienił. Celowo zepsute filtry
     organizacji i projektu (9) oraz nieopisana trasa oblewają test. W CI nie da się go pominąć brakiem bazy.
3. **Logi bez danych z adresu.** Żądanie w logu ma metodę i wzorzec trasy (`/o/:org/p/:slug`), bez adresu i parametrów.
   Test czyta log po próbie wejścia na cudzy projekt i po `/callback`.
   - Zrobione 2026-12-24: `src/logging.ts`, testy `test/logging.test.ts`; test izolacji sprawdza też log po każdej próbie.
     Nieznany adres jest w logu bez adresu (`route: null`), a odpowiedź 404 się nie zmieniła. Błąd ma w logu typ, kod,
     miejsce w kodzie, a z Postgresa tabelę i ograniczenie; komunikat tylko z błędów tej usługi, bo Postgres, sieć
     i `JSON.parse` cytują wartość. „run received” nadal nazywa organizację i projekt nadawcy.
4. **Bieżąca organizacja w sesji i przełącznik.**
   - `migrations/004_session_organization.sql`: `ALTER TABLE sessions ADD COLUMN organization text` (może być pusta).
     Pusta wartość w sesji sprzed wdrożenia znaczy pierwszą alfabetycznie, więc nikogo nie wylogowuje.
   - `inOrg()` porównuje adres z bieżącą organizacją i bierze z niej rolę (decyzja 1); `POST /organization` ją zmienia.
   - Przełącznik w pasku górnym obok menu suity, bez skryptu, z klas `dis-*`; menu boczne pokazuje tylko nazwę. Z jedną
     organizacją nie ma go wcale.
   - Testy: przełączenie, rola po przełączeniu, dwie karty przeglądarki, wybór cudzej organizacji, sesja bez kolumny,
     jedna organizacja; strony w `browser-test/`.
   - Próba migracji przed prod: niżej.
   - Zrobione 2026-12-24: `currentOrg()` w `src/web/sessions.ts`, testy `test/organization.test.ts`, test izolacji z osobą,
     która ma role w obu organizacjach. Strona innej organizacji osoby odpowiada 409, taka sama dla istniejącego
     i nieistniejącego projektu; po przełączeniu otwiera się adres z linku. Formularz z karty zostawionej w poprzedniej
     organizacji niczego nie zmienia i nie jest wysyłany ponownie.
5. **`qa login --organization <alias>`** (`dbqm45/qa-platform`). `qa` prosi o `openid organization:<alias>`, zapisuje
   zakres w sesji i pokazuje organizację. Bez opcji prosi o `organization:*`, jak dziś. Gdy `QA_QUALITY_ORG` różni się od
   organizacji zalogowania, `qa` nie wysyła i mówi dlaczego. Wymaga potwierdzenia z DI Identity (niżej).
   - Zrobione: `dbqm45/qa-platform#22` (qa 0.2.11), sprawdzone ręcznie na Keycloak 26.7.5 z realmem z `configure`
     DI Identity; token z `organization:<alias>` niesie tylko tę organizację, także po odświeżeniu. Od
     `dbqm45/di-identity#81` pilnuje tego test w CI DI Identity („Potrzeby od innych aplikacji”).
6. **Koniec nagłówka `X-Quality-Organization`** w `POST /api/v1/executions` i `GET /api/v1/model` (decyzja 2), po wydaniu
   `qa` z kroku 5. Strona „Get started” podaje nowe polecenie zamiast `QA_QUALITY_ORG`. Test: nagłówek niczego nie
   zmienia. Potem `qa` przestaje go wysyłać.
   - Zrobione 2026-12-25: `uploadOrganization()` w `src/quality/api.ts`, wspólne dla przebiegów i modelu. Token osoby,
     który daje rolę `editor` albo `admin` w dokładnie jednej organizacji, działa jak dziś, także ze starszym `qa`; przy
     kilku 409 z podpowiedzią `qa login --organization <alias>`, przed odczytem treści, nawet gdy projekt jest tylko
     w jednej. Nagłówek nie zmienia niczego (testy `quality-api`, `model-api`, próby w teście izolacji).

7. **Token kryteriów organizacji** (decyzja 6 planu `docs/plan-wielodostepnosc.md` w `dbqm45/ci_for_sdlc`). Admin
   DI Quality w organizacji wkleja na jej stronie (`/o/<org>`, sekcja „DI Definition criteria token”) token kryteriów
   wystawiony w DI Definition (Settings → Organization tokens, zakres `criteria`, `dit_…`). Usługa trzyma go w tabeli
   `definition_tokens` (migracja 005), zaszyfrowany AES-256-GCM kluczem `QUALITY_TOKEN_KEY`, z organizacją jako danymi
   powiązanymi, i nigdy go nie pokazuje ani nie loguje. Strona historyjki pyta DI Definition tym tokenem, a organizacja
   bez tokenu kontem usługowym, jak dotąd. 401 albo 403 na token organizacji to stan „refused”: strona mówi, że trzeba
   wystawić nowy. Bez `QUALITY_TOKEN_KEY` formularz mówi, że operator go nie ustawił, a reszta działa jak dziś.
   - Zrobione 2026-12-25: `src/quality/sealed.ts`, `definitionSource({ organizationToken })`, trasy
     `POST /o/:org/definition-token` i `…/remove` (tylko admin, token formularza, origin); testy w `definition.test.ts`,
     `projects-web.test.ts`, `db.test.ts`, `config.test.ts`, test izolacji z tokenem w obu organizacjach i strona
     `definition-token-admin` w `browser-test/`.

Kroki 2 i 3 nie zależą od innych. Krok 4 korzysta z testu z kroku 2.

## Migracja 004: próba i wycofanie

- **Próba:** lokalny Postgres w wersji z serwera, migracje 001–003, przykładowe projekty, tokeny, przebiegi i sesje.
  Potem 004, porównanie liczby wierszy i sum plików, start nowej wersji i strony dla starej sesji. Wynik idzie do
  opisu PR-a i raportu przed wdrożeniem.
- **Wycofanie:** poprzedni `DI_QUALITY_TAG`. Wersja 0.1.6 podaje nazwy kolumn w każdym zapytaniu do `sessions`, więc
  dodatkowa, pusta kolumna jej nie przeszkadza; próba to sprawdza. Kolumny nie trzeba usuwać. W ostateczności:
  `ALTER TABLE sessions DROP COLUMN organization` i usunięcie wiersza `004_session_organization.sql` z
  `schema_migrations`. Dane projektów nie są ruszane.
- **Wynik próby 2026-12-24** (Postgres 16, bez dostępu do prod: strukturę założyła wydana wersja 0.1.6): 40 projektów,
  4000 przebiegów z raportami, 502 sesje. Po 004 liczba wierszy i sumy wszystkich tabel bez zmian, sesje sprzed migracji
  działają dalej. Wersje 0.1.7 i 0.1.6 startują na bazie po 004, czytają sesje i zapisują nowe. Powrót do nowej wersji
  i ścieżka ostateczna też działają.
- Po wycofaniu osoba z kilkoma organizacjami znowu widzi wszystkie naraz, jak dziś.

## Potrzeby od innych aplikacji

- **DI Identity, przed krokiem 5:** test na prawdziwym Keycloaku, że `di-quality-cli` z zakresem
  `openid organization:<alias>` (device grant, osoba w dwóch organizacjach) dostaje role tylko tej organizacji, także po
  odświeżeniu tokenu. `docs/plan-role-per-organizacja.md` podaje dla tego zakresu i pusty obiekt, i poprawny claim.
  Zrobione: `dbqm45/di-identity#81`, test „qa login --organization” w `test/keycloak.test.ts` (logowanie urządzeniem,
  dwa odświeżenia, weryfikator z odbiorcą `di-quality`); przechodzi na Keycloak 26.7 i sprawdza każdą jego nową wersję.
- **DI Identity, decyzja DO2:** token klienta `di-quality-model` nie mówił, której organizacji dotyczy, więc gateway
  jednej mógłby go użyć u drugiej. Zrobione w kroku 8e planu modelu (`docs/plan-model-wielu-firm.md` w
  `dbqm45/di-identity`): DI Quality prosi o token z zakresem `model-gateway-<alias>` organizacji żądania, z odbiorcą
  `di-model-gateway:<alias>`; organizacja bez zakresu nie dostaje tokenu. Zalecenie `app_key` zostaje do kroku 8f.
- **DI Definition:** konto usługowe czyta kryteria tylko w `CI_SUITE_ORGANIZATION`. Inna organizacja ma własny token
  kryteriów (krok 6 w `dbqm45/ci_for_sdlc`, PR 195), który trasa przyjmuje tylko dla jego organizacji; tu krok 7. Bez
  tokenu druga organizacja widzi wyniki z tagów, bez treści kryteriów.
- **di-deploy i di-contract (sesja DI Release Control):** po wydaniach `DI_QUALITY_TAG` i wpis w `suite.yaml`. Od
  kroku 7 także `QUALITY_TOKEN_KEY` w `env/quality.env`, losowany przez `scripts/init.sh`.

## Czego nie robi

- Nie zmienia ról ani kontraktu.
- Nie usuwa danych organizacji (etap 2, punkt 3 planu pilotu).
