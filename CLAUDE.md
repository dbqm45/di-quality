# CLAUDE.md

DI Quality — usługa Delivery Intelligence Suite z wynikami testów i raportami (opis w `README.md`, po polsku; plan
w `dbqm45/qa-platform` `docs/plan-quality-service.pl.md`). Repo z `dbqm45/di-service-template`; zasady szablonu
obowiązują, poprawki wspólne dla wszystkich usług trafiają najpierw do szablonu.

- Kod po angielsku, TypeScript `strict`, uruchamiany przez Node bez kompilacji (type stripping): tylko składnia
  wymazywalna (`erasableSyntaxOnly`), importy względne z rozszerzeniem `.ts`.
- Zależności w czasie działania: tylko `fastify` i `pg`; nowa zależność tylko z uzasadnieniem w treści commita.
  Kryptografia (JWT, HMAC) na `node:crypto`. Playwright i axe-core tylko w `browser-test/` (własny lockfile).
- Każda trasa API z danymi: `requireIdentity`, a gdzie trzeba `requireRoleIn` (role w organizacji żądania;
  `requireRole` tylko dla kont usługowych innych aplikacji). Wyjątek: `POST /api/v1/executions` i `GET /api/v1/model` (poświadczenie w `onRequest`, przed
  odczytem treści) przyjmują token wysyłki projektu (`dqu_…`, w bazie SHA-256; projekt zawsze z tokenu, nigdy z treści
  żądania) albo token dostępu osoby z `qa login` (`di-quality-cli`; tylko osoba, nigdy agent ani konto usługowe;
  projekt z treści tylko w organizacji, w której osoba ma rolę `editor` albo `admin`). Każda strona z danymi: sesja z `src/web/routes.ts` i
  organizacja z `session.roles`; inna organizacja to 404. Logowanie w przeglądarce tylko dla osoby, nigdy dla agenta
  ani konta usługowego, i bez zakresu `email` (DI3). Każda zmiana z formularza: token formularza sesji i origin z
  `PUBLIC_URL`.
- Nowa trasa: wpis w `ROUTES` w `test/isolation.test.ts`, a gdy oddaje dane organizacji, także próby wejścia z drugiej
  organizacji w `attempts()`.
- Strony to HTML z serwera bez skryptów, z CSP `PAGE_CSP` (`default-src 'none'`, `style-src 'self'`): żadnego
  `<script>`, `style=` ani adresu spoza usługi. Każda wartość spoza kodu przez `escape()`. Kształty i stany z klas
  `dis-*` przypiętego `src/web/design/`; własne klasy `dq-*` w `src/web/assets/quality.css`, wartości tylko z tokenów.
  Nowa strona: test w `test/` (`web.test.ts`, `projects-web.test.ts`) i wpis w `browser-test/pages.test.ts` (axe-core, telefon i desktop).
  Jedyny wyjątek to `report.html` z `qa` (`…/e/<id>/report.html`): oddawany bez zmian, ale z CSP `REPORT_CSP`
  (`sandbox`, bez skryptów, tylko style w pliku i obrazy/czcionki `data:`), bez ciasteczek i tylko po zalogowaniu z rolą
  w organizacji; nigdy w ramce stron usługi. Repozytorium i commit przebiegu pokazuj jako tekst, nie odnośnik.
- Nie wysyłaj żądań pod adres z treści żądania; adresy innych usług tylko z konfiguracji (`OIDC_ISSUER`, `DEFINITION_URL`).
- Nie loguj tokenów, sekretów, ciasteczek, podpisów ani treści wyników testów. Adresu żądania też nie: log ma metodę
  i wzorzec trasy, a błąd przechodzi przez `errorForLog()` (`src/logging.ts`).
- `contract/` i `src/web/design/` to przypięte kopie `dbqm45/di-contract`: nie edytuj ich tutaj; zmiana w
  `tools/contract-pin.json` + `npm run contract:sync` albo `tools/design-pin.json` + `npm run design:sync`.
- Zmiana schematu bazy tylko nową migracją `migrations/NNN_opis.sql`; nigdy nie zmieniaj zastosowanej.
- Przed commitem: `npm run typecheck && npm test` (z `TEST_DATABASE_URL`, gdy zmiana dotyka bazy), a przy zmianie
  stron także `npm test --prefix browser-test`; CI robi to samo, z Postgresem i Chromium.
- Commity i tytuły PR: Conventional Commits po angielsku, tryb rozkazujący, bez kropki, ≤ 72 znaki, zakres małymi
  literami. Praca na gałęzi, PR do `main`, scalanie squash. Wersję i `CHANGELOG.md` ustawia workflow Release.
