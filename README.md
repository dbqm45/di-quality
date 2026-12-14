# DI Quality

Usługa DI Quality w Delivery Intelligence Suite: wyniki testów i raporty projektów organizacji, za logowaniem suity.
Narzędzie wiersza poleceń, które te testy uruchamia (`qa`), żyje w `dbqm45/qa-platform`; plan usługi to
`docs/plan-quality-service.pl.md` tam (kroki Q0–Q4, decyzje Q-1…Q-7). Repo powstało z `dbqm45/di-service-template`
0.1.5 i dziedziczy jego zasady (`CLAUDE.md`).

Stos wg decyzji DA4: **TypeScript + Fastify + Postgres**, Node uruchamia TypeScript wprost (type stripping, Node ≥
22.18), bez kroku budowania. Na serwerze suity działa z `dbqm45/di-deploy` (obraz `ghcr.io/dbqm45/di-quality`).

## Co jest w wersji 0.1 (krok Q1)

| Część | Pliki | Co daje |
|---|---|---|
| Logowanie w przeglądarce | `src/web/routes.ts`, `src/web/sessions.ts`, `migrations/001_sessions.sql` | `GET /login` → usługa tożsamości suity (klient poufny `di-quality`, code flow z PKCE, zakres `openid profile organization:*`, bez e-maila — DI3), `GET /callback` sprawdza token dostępu weryfikatorem szablonu; wejdzie tylko osoba (nigdy agent ani konto usługowe) i tylko do organizacji, w których token daje jej rolę DI Quality (`viewer`, `editor`, `admin`); sesja w bazie (tylko SHA-256 ciasteczka `dq_session`, 12 godzin), wylogowanie `POST /logout` z tokenem formularza i z tego originu |
| Strony | `src/web/pages.ts`, `src/web/assets.ts`, `src/web/assets/quality.css` | powłoka suity (`dis-shell`: panel boczny z organizacją i osobą, pasek z okruszkami), strona logowania, odmowy, pusta lista projektów `GET /o/<organizacja>`; bez skryptów, CSP `default-src 'none'`, arkusz, czcionki Inter i znaki aplikacji z `/assets/` |
| Wygląd suity | `src/web/design/`, `tools/design-pin.json`, `tools/sync-design.ts` | przypięta kopia `design/` z `dbqm45/di-contract` (tokeny, klasy `dis-*`, ikony, znaki, czcionki), sprawdzana w CI (`npm run design:check`) |
| Przełącznik aplikacji | `src/web/suite-apps.ts` | aplikacje osoby w organizacji z usługi tożsamości (`GET /api/suite/applications`, kontrakt 0.38.0) tokenem `client_credentials` klienta `di-quality` (rola `di-identity:applications-reader`); 5 minut w pamięci, błąd minutę, nigdy nie przerywa strony |
| API | `src/app.ts` | `GET /health` (wersja i stan bazy), `GET /api/me` (token suity); ochrona tras z szablonu: `requireIdentity`, `requireRoleIn`, `requireHuman`, `requireService` |
| Kontrakt | `contract/`, `tools/contract-pin.json` | przypięta kopia `dbqm45/di-contract` 0.38.0 |
| Testy | `test/`, `browser-test/` | `node:test` z fałszywą usługą tożsamości; strony w Chromium z axe-core (WCAG 2.2 AA), bez przewijania w bok na telefonie, zrzuty ekranu jako artefakt CI |

Projekty, tokeny wysyłki i przyjmowanie wyników z `qa test` to krok Q2, raport i kryteria — Q3, statusy w DI
Definition — Q4.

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
własna rola w Postgresie, `env/quality.env`. W DI Identity klient `di-quality` dostaje adres powrotu
(`REDIRECT_DI_QUALITY`), adres strony do przełącznika (`APP_URL_DI_QUALITY`) i rolę
`di-identity:applications-reader` dla swojego konta usługowego. `compose.yaml` i `Caddyfile` w tym repo służą do
uruchomienia usługi osobno na jednej maszynie.

## Czego wersja 0.1 nie robi (świadomie)

- Nie przyjmuje jeszcze wyników testów ani nie pokazuje raportów (Q2, Q3).
- Logowanie w toku (stan i weryfikator PKCE) trzyma w pamięci procesu: usługa działa w jednej instancji; restart
  w trakcie logowania wymaga ponownego kliknięcia „Sign in”.
- Nie odbiera zdarzeń suity: przyjmowanie podpisanych zdarzeń z szablonu usunięto, bo DI Quality nie ma ich jeszcze
  w kontrakcie jako odbiorca; wróci, gdy będzie potrzebne.
