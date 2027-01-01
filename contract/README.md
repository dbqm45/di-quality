# Kontrakt suity (Delivery Intelligence Suite)

Schematy i zasady wspólne dla aplikacji suity: pdi, tf, ci_for_sdlc, ShipScope i kolejnych; do 0.14.0 w repo pdi, od 2026-11-22 w [dbqm45/di-contract](https://github.com/dbqm45/di-contract) ([decyzja D1](https://github.com/dbqm45/pdi/blob/main/docs/decyzje.md)).
Wersjonowany wg SemVer 2.0.0 w [`contract.json`](contract.json); zmiana niezgodna wstecz podnosi wersję główną
(w 0.x — drugą liczbę). Odbiorca zdarzeń przypina wersję przez pole `contract_version`.

Wersja: `0.48.0`. Historia: 0.48.0 — polityka bramek organizacji (DV2 część 2, decyzje 1–7 [planu](https://github.com/dbqm45/pdi/blob/main/docs/plan-dv2-polityka-bramek.md) z 2026-12-31): schemat [`gate-policy.schema.json`](gate-policy.schema.json) — plik `gate-policy.yaml` w rejestrze DI Decision, zmieniany tylko decyzją człowieka nowego typu chronionego `policy.gates` (`decision` = DEC-n); reguły z `id`, opisem, bramkami (tylko `B1`, `B2`, `design-review`, jak `contract.json` → `gate_policy.gates`), trybem `shadow` (werdykt liczony i zapisywany obok pozycji, bez wpływu na bramkę) albo `active` (wymaga `activated`: decyzji człowieka, która regułę włączyła), warunkiem `when` (`levels`: `low` / `medium`, nigdy `high`; opcjonalnie `exclude_categories` i `repos`), oknem weta i co najmniej jednym przykładem `must_stay_human`, którego reguła nie może przepuścić; prośba bez oceny ryzyka, z oceną bez `base`, z poziomem albo pozycją `high` albo z kategorią z `gate_policy.human_categories` (`auth`, `payments`, `schema`, `deploy`, `spec`, `tests-weakened`) zawsze idzie do człowieka; wersja polityki to SHA-256 pliku z LF; werdykty wzorcowe w [`fixtures/gate-policy/cases.json`](fixtures/gate-policy/cases.json) z wzorcową implementacją w `tools/check_contract.py` (pdi i tf dają te same wyniki); opcjonalne `policy` (`rule`, `version`, `veto_until`) w `gate.decided`, tylko przy `outcome: approved`: bramkę przepuściła reguła, nie człowiek (fabryka zapisuje to w `decisions.md`; weto decydenta to nowe `gate.decided` bez `policy`); `authority: policy` w decyzji i w `decision.recorded` z `automation` na poziomie 2 z `rule`, `policy_version` i `veto_until`; opis `risk` w `gate.requested` odsyła do polityki; bez nowych pól nadawca i odbiorca działają jak dotąd; odrzucane warianty sprawdza `tools/check_contract.py`; zgodnie wstecz; 0.47.0 — opcjonalne pole `flaky` (wartość logiczna) w `failures[]` zdarzenia `tests.completed` (DV8, decyzja 5 [planu](https://github.com/dbqm45/pdi/blob/main/docs/plan-dv8-zaufanie-do-testow.md) z 2026-12-31): `true`, gdy DI Quality uznała nieudany test za niestabilny już przed tym przebiegiem (ten sam test z tymi samymi krokami dał na tym samym commicie i w tym samym środowisku i wynik pozytywny, i negatywny); DI Quality zwraca tę listę w odpowiedzi na wysyłkę, a `qa` wpisuje ją do zdarzenia; pole nie zmienia `outcome`, a odbiorca pokazuje taki test przy bramce jako znany niestabilny, bez blokowania; bez pola o niestabilności nic nie wiadomo; odrzucane warianty (tekst, liczba, `null`, inne nowe pole) sprawdza `tools/check_contract.py`; zgodnie wstecz; 0.46.0 — ustalenia z komentarzy zgłoszenia w historyjce (AN12, decyzje 1–7
[planu](https://github.com/dbqm45/pdi/blob/main/docs/plan-an12-ustalenia-z-komentarzy.md) z 2026-12-30): w
[`story.schema.json`](story.schema.json) opcjonalne `findings` — `kind` `rejected` (odrzucony wariant) / `non_goal`
(czego nie robimy) / `decision` (ustalenie zmieniające sposób wykonania), `text`, `source` (komentarz: `ref` `#N` =
miejsce u źródła liczone przed odsianiem szumu, `author` bez e-maila, `at` dzień, `quote` do 300 znaków, dosłownie
w komentarzu po filtrze), `accepted_by` (człowiek, agent nigdy) i `accepted_at`; ustalenie bez przyjęcia nie
wychodzi poza aplikację, która je zaproponowała; opcjonalne `scenarios[].source` — skąd kryterium: `description`,
`criteria_field` albo `comment` z `ref` (kryterium z komentarza tylko po przyjęciu przez człowieka); zestaw
[`fixtures/comment-noise/`](fixtures/comment-noise/README.md): reguły filtra szumu (boty, same potwierdzenia, zmiany
statusu, cytaty, podpisy, limity) i przypadki, które przechodzą tf i DI Definition, z wzorcową implementacją
w `tools/check_contract.py`; historyjka bez nowych pól przechodzi jak dotąd; zgodnie wstecz; 0.45.0 — schemat [`agent-permissions.schema.json`](agent-permissions.schema.json):
macierz uprawnień agentów organizacji (AN16, decyzje 1–8
[planu](https://github.com/dbqm45/pdi/blob/main/docs/plan-an16-uprawnienia-agentow.md) z 2026-12-30) — `organization`,
`updated_at`, `updated_by` (człowiek bez e-maila; agent nigdy) i wiersze `agents`: nazwa agenta jak `agent.name`
w dzienniku agentów albo `*` (każdy agent bez własnego wiersza, bez właściciela), opcjonalnie właściciel i notatka,
`systems` — system (nazwy jak `action.target.system`, małymi literami, lista otwarta) → poziom `none` / `read` /
`propose` / `execute` (słownik `action.kind` z `none` na początku); system bez wpisu bierze poziom z wiersza `*`,
a bez niego `read`; organizacja bez macierzy działa jak dotąd; macierz tylko zaostrza politykę repozytorium fabryki;
właścicielem jest usługa tożsamości suity, fabryka trzyma kopię w `.tf/config/permissions.yaml`; jeden wiersz na
agenta i odrzucane warianty sprawdza `tools/check_contract.py`; zgodnie wstecz; 0.44.2 — poprawka opisu `auth` w
[`model-connection.schema.json`](model-connection.schema.json), kształt bez zmian: przejście się skończyło (krok 8f
[planu modelu AI dla wielu firm](https://github.com/dbqm45/di-identity/blob/main/docs/plan-model-wielu-firm.md),
DI Identity 0.1.59), więc token klienta modelu ma tylko odbiorcę `di-model-gateway:<alias>` jednej organizacji, a
wspólnego `di-model-gateway` już nie ma. 0.44.1 — poprawka opisu `auth` w
[`model-connection.schema.json`](model-connection.schema.json), kształt bez zmian, krok 8a
[planu modelu AI dla wielu firm](https://github.com/dbqm45/di-identity/blob/main/docs/plan-model-wielu-firm.md): przy
`suite_token` token klienta modelu dla jednej organizacji (`scope=model-gateway-<alias>`, odbiorca
`di-model-gateway:<alias>`, wspólny `di-model-gateway` do końca przejścia); przy `app_key` klucz instalacji tylko
dla organizacji suity, dla innej `no_key`. 0.44.0 — opcjonalne pole `organization` w kopercie zdarzenia
([`event.schema.json`](event.schema.json)), krok 6
[planu wielu organizacji DI Decision](https://github.com/dbqm45/pdi/blob/main/docs/plan-wielodostepnosc.md): alias
organizacji w usłudze tożsamości suity, w której zaszło zdarzenie (kształt jak `organization` incydentu); bez pola
zdarzenie należy do organizacji domyślnej odbiorcy, jak dotąd; odbiorca wielu organizacji zapisuje je tylko w tej
organizacji i tylko z podpisem ważnym dla niej, inne odrzuca bez zapisu i bez aliasów innych organizacji w odpowiedzi;
para `id` i `organization` jest kluczem deduplikacji; nadawca wysyła pole dopiero do odbiorcy z przypiętym 0.44.0
(starszy odrzuca nieznane pole); zgodne wstecz;
0.43.0 — podłączanie przestrzeni Slacka z konsoli suity w `channels-settings` (krok 3
[planu wielu organizacji DI Channels](https://github.com/dbqm45/di-channels/blob/main/docs/plan-wielodostepnosc.md)):
`POST`/`DELETE /api/suite/slack-install?organization=<alias>` (`$defs.install_request` → `$defs.install`: adres
instalacji w Slacku, ważny 10 minut, jednorazowy; DELETE odłącza przestrzeń podłączoną z konsoli), w `state.slack`
opcjonalne `source` (`env` / `console`), `connected_at` i `connected_by`; zgodne wstecz;
0.42.0 — typ decyzji `incident.response` (AN2 krok 3, [plan](https://github.com/dbqm45/pdi/blob/main/docs/plan-an2-incydenty.md)): reakcja na incydent produkcyjny (`rollback` / `fix_forward` / `flag_off` / `none`, jak `response` w rekordzie incydentu), w katalogu `autonomy.decision_types` i wśród typów chronionych (`autonomy.protected_types`, poziom 3 na stałe w [`autonomy.schema.json`](autonomy.schema.json), jak `release.go`): decyduje człowiek, automat nigdy; DI Decision otwiera ją w skrzynce przy incydencie `sev1` i `sev2`; polityka autonomii z tym typem poniżej poziomu 3 nie przechodzi schematu (typ jest nowy, więc żadna jej nie miała); 0.41.0 — incydenty (AN2, decyzja DO7: bez zewnętrznego narzędzia incydentów, [plan](https://github.com/dbqm45/pdi/blob/main/docs/plan-an2-incydenty.md)): schemat [`incident.schema.json`](incident.schema.json) — rekord incydentu w rejestrze DI Decision (`incidents/INC-n.json`): `id` (`INC-n`), `organization`, `source_id` (identyfikator u nadawcy, klucz idempotencji), `title` (bez treści alertu, logów i danych osobowych), `severity` (`sev1`–`sev4`), `status` (`open` / `resolved`, `resolved_at` tylko przy rozwiązanym), `opened_at` (początek MTTR), opcjonalnie `detected_at`, `detected_by` (`monitor` z `tool` / `person` z `name` / `agent` z `id`, bez e-maila), `services` (nazwy z katalogu usług), `environment`, `deployment` (usługa i wersja albo ref, czas wdrożenia), `change`, `url` (https, bez danych logowania), `response` (`rollback` / `fix_forward` / `flag_off` / `none`, z decyzji człowieka), `decision`, `report` (`incidents/INC-n.md`), `updated_at`; zdarzenia `incident.opened` i `incident.resolved` z tymi samymi polami (rozwiązanie niesie też pola otwarcia, więc incydent bez odebranego otwarcia zapisuje się od razu jako rozwiązany); nowy nadawca `monitor` — narzędzie monitoringu organizacji przez ogólny podpisany webhook, wysyła tylko te dwa zdarzenia i nie jest aplikacją suity (bez wartości w `origin.app` i `source.kind` decyzji); spójność rekordu i zdarzeń oraz odrzucane warianty sprawdza `tools/check_contract.py`; zgodnie wstecz; 0.40.1 — poprawka opisu w [`model-connection.schema.json`](model-connection.schema.json), kształt bez zmian: gatewaya nigdy nie woła usługa tożsamości — listę modeli, „Sprawdź model” i stan robi zawsze aplikacja na podpisane żądanie konsoli, także przy `auth: suite_token`, gdzie wysyła token swojego klienta modelu (bez żadnej roli w suicie, audience `di-model-gateway`), nigdy tokenu konta usługowego; `via` w odczycie listy i sprawdzeniu to zawsze aplikacja; `no_key` obejmuje brak sekretu klienta modelu; 0.40.0 — schemat [`model-connection.schema.json`](model-connection.schema.json): połączenie organizacji z modelem (AN14, decyzja DS5 — model wskazuje organizacja, własny gateway albo API dostawcy; suita nie buduje bramy) — `base_url` (https, bez danych logowania, zapytania i `/v1`; tylko adres publiczny, chyba że instalacja dopuści sieć prywatną), `auth` (`suite_token` — gateway ufa tokenom suity, JWKS; `app_key` — klucz zostaje w konfiguracji każdej aplikacji), `protocol` wykryty po `GET /v1/models` (`openai` / `anthropic`, `null` przed pierwszym odczytem), `default_model` i opcjonalny `fast_model` z listy gatewaya, `listing` (ostatni odczyt listy: same identyfikatory, `reason` przy błędzie), `checks` (wynik „Sprawdź model” dla każdego z dwóch modeli: `passed` / `failed`, stała przyczyna, czas, model, który odpowiedział, kto uruchomił), `updated_at`, `updated_by` (osoba bez e-maila); właścicielem jest usługa tożsamości, a aplikacje czytają je przez `GET /api/suite/model-connection?organization=<alias>` tokenem konta usługowego z rolą `di-identity:model-connection-reader` (404 = własne zmienne środowiska, DS2); przy `app_key` konsola prosi aplikację z kluczem o listę, sprawdzenie i stan (`$defs.listing`, `$defs.check_request`, `$defs.check`, `$defs.status`: źródło modelu `suite` / `env` / `none`, AI `on` / `off`, klucz `present` / `missing` / `not_needed`) żądaniami podpisanymi osobnym sekretem, a adres aplikacja bierze z usługi tożsamości, nigdy z żądania; nigdzie klucza, tokenu, treści zapytań i odpowiedzi; odrzucane warianty sprawdza `tools/check_contract.py`; zgodnie wstecz; 0.39.0 — dwa schematy AN15 ([plan budowy suity §3c](https://github.com/dbqm45/pdi/blob/main/docs/plan-budowy-suity.md)): [`ai-inventory.schema.json`](ai-inventory.schema.json) — inwentarz systemów AI organizacji, z wpisem `ai-system` (`$defs.ai_system`): `id`, `name`, `kind` (`feature` / `agent` / `skill` / `prompt` / `model`), opcjonalnie `version`, właściciel (osoba bez e-maila; dla agenta też `agent_id`, DI4), `status` (`planned` / `pilot` / `production` / `retired`), `runs_in` (aplikacje, usługi z katalogu, repozytoria), `models` (nazwy z gatewaya organizacji, DS5), `risk` (klasa według Aktu o AI: `unclassified` / `minimal` / `limited` / `high` / `prohibited`, rola `provider` / `deployer`, uzasadnienie, decyzja, termin przeglądu), `data` (klasy danych wejściowych), `sources` (pochodzenie, K4), `dpia`, `decisions`; system w pilotażu albo na produkcji musi mieć klasę i nie może być zakazany; żyje jako plik w rejestrze DI Decision, dopóki nie powstanie DI AI Registry; [`agent-audit-event.schema.json`](agent-audit-event.schema.json) — wpis dziennika działań agenta (wiersz eksportu JSON Lines, T7): agent z właścicielem, `ai_system`, model, który odpowiedział (`model.answered`, DS5), działanie (`read` / `propose` / `execute` jak w macierzy AN16, narzędzie, cel, streszczenie), `outcome` (`done` / `failed` / `denied`), kto zatwierdził (`approval`), poziom autonomii, zmiana, przebieg, koszt; bez treści promptów, plików i poleceń; spójność obu sprawdza `tools/check_contract.py`; zgodnie wstecz; 0.38.0 — schemat [`applications.schema.json`](applications.schema.json): aplikacje suity dla jednej osoby w organizacji, z których każda aplikacja rysuje przełącznik aplikacji (siatka w pasku górnym, decyzja W5 [planu redesignu](https://github.com/dbqm45/pdi/blob/main/docs/plan-redesign-suity.md)) — odpowiedź usługi tożsamości na `GET /api/suite/applications?organization=<alias>&sub=<id osoby>`: aplikacje włączone w organizacji w kolejności suity, każda z `app` (klient w usłudze tożsamości, znak `design/marks/<app>.svg`), `name`, `url` (https z konfiguracji usługi tożsamości albo `null`) i `access` (czy osoba ma w niej rolę); żądanie tokenem konta usługowego z rolą `di-identity:applications-reader`; bez e-maila i listy ról; zgodnie wstecz; 0.37.0 — schemat [`channels-settings.schema.json`](channels-settings.schema.json): zasady powiadomień DI Channels (AC4) — godziny ciszy (`from`, `until`, `weekends`, `time_zone`), zatwierdzający zapasowy (osoba suity: `name`, `id` = `sub`, bez e-maila, albo `null`), obserwowane kanały (`watch`, do 20 publicznych kanałów) i propozycje (`problems`, `decisions` osobno), `updated_at`; właścicielem jest DI Channels (plik na wolumenie), konsola suity czyta je i zmienia przez GET i PUT `/api/suite/channels-settings` podpisane osobnym sekretem; `$defs.state` (odpowiedź: wartości w mocy, `managed` = pola ze środowiska tylko do odczytu, `editable`, stan instalacji Slacka bez tokenu, historia) i `$defs.update` (treść PUT z `base`, odmowy 409, 422, 403); zgodne wstecz; 0.36.0 — schemat [`operating-model.schema.json`](operating-model.schema.json): model operacyjny organizacji (N1, AC3, [plan budowy suity §2b](https://github.com/dbqm45/pdi/blob/main/docs/plan-budowy-suity.md)) — decydent i opcjonalny zastępca domyślni (`name`, `id` = `sub` w usłudze tożsamości suity, bez e-maila), `deputy_after_deadline`, `deputy_protected`, `service_owner` (`inform` / `may`), `business_days` i `types` (wyjątki per typ decyzji, `deputy: null` = bez zastępcy), `updated_at`; właścicielem jest DI Decision, a konsola suity czyta go i zmienia przez `GET`/`PUT /api/suite/operating-model?organization=<alias>` (odpowiedź `$defs.state`: model, `editable`, `reason`, znane typy, ostatnie 20 zmian; treść `PUT` `$defs.update`: model, `base` = widziane `updated_at`, autor z sesji konsoli, opis; odmowy 409, 422, 403), podpis `X-DI-Signature` nad `"<timestamp>.<METODA>.<ścieżka z zapytaniem>.<treść>"` osobnym sekretem pary pdi–konsola; bez sekretu tras nie ma; zastępcę różnego od decydenta sprawdza `tools/check_contract.py`; zgodnie wstecz; 0.35.0 — opcjonalne pole `started_by` (`actor`, jak w `run.started`) w `tests.completed`: kto uruchomił przebieg testów — osoba zalogowana w DI Quality przez usługę tożsamości suity (`qa login`; `id` = `sub`, `kind: human`) albo automat (`kind: automation`); bez logowania pole się pomija; pdi pokazuje je przy wyniku testów; zgodnie wstecz; 0.34.0 — opcjonalne pole `authority` w decyzji i w `decision.recorded`: z jakiego tytułu zdecydował `decided_by` według operating modelu odbiorcy (N1, [plan budowy suity §3b](https://github.com/dbqm45/pdi/blob/main/docs/plan-budowy-suity.md)) — `decider` (decydent typu decyzji), `deputy` (zastępca: w czasie zapisanej nieobecności albo po terminie), `escalation` (adresat eskalacji z 0.27.0), `service_owner` (właściciel albo zastępca usługi zmiany z katalogu 0.33.0, gdy operating model mu na to pozwala); zgodnie wstecz; 0.33.0 — schemat [`service-catalog.schema.json`](service-catalog.schema.json): katalog usług i właścicieli organizacji (AN4, [plan budowy suity §3c](https://github.com/dbqm45/pdi/blob/main/docs/plan-budowy-suity.md)) — dla każdej usługi `name` (kształt `applies_to.components`), `owner` (jedna osoba: `name`, opcjonalnie `id` = `sub` w usłudze tożsamości suity, bez e-maila), opcjonalnie `deputy`, `team`, `kind` (`frontend` / `backend` / `worker` / `library` / `data` / `other`), `status` (`active` / `deprecated`), `repos` (`repo`, opcjonalnie `path` w monorepo) i `depends_on` (nazwy usług z tego samego katalogu); czytają go DI Channels (routing N5), DI Release (usługi) i DI Decision (zatwierdzający); unikalność nazw i zależności sprawdza `tools/check_contract.py`; zgodnie wstecz; 0.32.0 — `source.kind: agent` w decyzji: decyzja zapadła w dowolnym narzędziu agentowym (Claude Code z pluginami, Cursor, Copilot CLI i inne) połączonym z pdi przez MCP, a wymagane wtedy pole `source.tool` nazywa to narzędzie (małe litery, cyfry, `.`, `_`, `-`, do 64 znaków; wolny tekst bez listy w kontrakcie, więc nowe narzędzie nie wymaga nowej wersji); dotychczasowe `claude-cli` i `claude-ai` zostają; zgodnie wstecz (numer 0.32.0 zamiast 0.30.0: 0.31.0 wydano wcześniej); 0.31.0 — zdarzenie `problem.reported` (nowy nadawca `di-channels`, także w `origin.app` i `source.kind` decyzji): zgłoszenie problemu opisane przez człowieka w komunikatorze (kto / czego nie może / skutek, link do wiadomości, zgłaszający); pdi zapisuje je jako PRB `new`, powtórka tego samego `id` nie tworzy drugiego; zmiana tylko dodaje (0.30.0 jest w osobnym PR); 0.29.0 — schemat [`connections-summary.schema.json`](connections-summary.schema.json): odpowiedź aplikacji na podpisane `GET /api/suite/connections?organization=<alias>` konsoli suity (ekran Connections, krok 1b) — dla każdego narzędzia `state` (`connected` / `not_connected` / `error` / `expired`), opcjonalnie `scope` (liczba i jednostka), `connected_by` (nazwa, bez e-maila), `connected_at`, `last_fetch_at`, `error`, `places`; podpis `X-DI-Signature` nad `"<timestamp>.<ścieżka z zapytaniem>"` sekretem pary aplikacja–konsola; bez sekretu trasy nie ma (DS2: połączenia należą do aplikacji); zgodnie wstecz; 0.28.0 — zdarzenie `tests.completed`: wynik przebiegu testów z DI Quality (nowe źródło `di-quality`, także w `origin.app` i `source.kind` decyzji) — `execution_id`, `outcome` (`passed` / `failed` / `error`), `counts`, `subject` (`repo`, `commit`, opcjonalnie `version`, `environment`); opcjonalnie `change`, `items`, `scope` (`fe` / `be` / `full`), czas, `fingerprint` (skrót wyniku jako dowód dla bramki), do 20 `failures`, `mocked` (zależności zastąpione atrapą) i `report_url`; pierwszym odbiorcą jest pdi, które pokazuje wynik przy bramce — na start bez blokowania ([pytanie 7 planu budowy suity](https://github.com/dbqm45/pdi/blob/main/docs/plan-budowy-suity.md)); zgodnie wstecz; 0.27.0 — opcjonalne pole `escalation` w decyzji i w `decision.recorded`: decydent przekazał decyzję o tej jednej sprawie innej osobie (`by_id`, `by_name`, `to_id`, `to_name`, `reason`, `at`; po oddaniu sprawy `returned_at` i `return_note`) — DI Team T7 „Escalate” ([plan](https://github.com/dbqm45/pdi/blob/main/docs/plan-t7-escalate.md)); inaczej niż przy `consulted` decyduje adresat; zgodnie wstecz; 0.26.0 — opcjonalne pole `consulted` w decyzji i w `decision.recorded`: kogo decydent zapytał o zdanie przed decyzją i co odpowiedział (`person_id`, `name`, `option`, `reason`; `null` bez odpowiedzi) — DI Team T4 „Ask team” ([plan](https://github.com/dbqm45/pdi/blob/main/docs/plan-t4-ask-team.md)); zespół doradza, decyduje `decided_by`; zgodnie wstecz; 0.25.0 — opcjonalne pole `decided_by_id` w decyzji i w `decision.recorded`: stały identyfikator osoby, która zdecydowała (`sub` z tożsamości suity, DI Identity, ADR 17 §3 krok 4 — konsola pdi loguje przez suitę); `decided_by` zostaje nazwą do wyświetlenia; zgodnie wstecz; 0.24.0 — rozwiązanie bez kodu w triażu (DV7, [plan budowy suity §3d](https://github.com/dbqm45/pdi/blob/main/docs/plan-budowy-suity.md)): powód odrzucenia `no_code` i obiekt `no_code` (`kind`: `configuration` / `process_change` / `existing_feature`, `how` dla zgłaszającego) w zgłoszeniu i w rekomendacji triażu, wymagany przy tym powodzie; zgodnie wstecz; 0.23.0 — bez `status: reverted` w decyzji (niezgodne wstecz w 0.x: plik z tym statusem nie przechodzi schematu; żadna aplikacja go nie nadawała, a znaczenie nie było opisane): decyzję cofniętą bez innej w jej miejsce zapisuje się jako nową decyzję, która ją zastępuje ([`decision-record.md`](decision-record.md) §7); 0.22.0 — decyzje przypięte do kodu: opcjonalne `applies_to` w decyzji i w `decision.recorded` (`paths` — wzorce ścieżek względem korzenia repo z `*`, `?` i `**`, pasujące też do katalogu pliku; `components` — nazwy komponentów), zasady dopasowania w [`decision-record.md`](decision-record.md) §4a i przypadki w [`fixtures/applies-to/cases.json`](fixtures/applies-to/cases.json); odbiorca zwraca agentowi przyjęte decyzje dla plików, które zmiana rusza; zgodnie wstecz; 0.21.1 — bez zmian w polach: opis `artifact_sha256` mówi wprost, że skrót liczy się z końcami linii LF (CRLF → LF), jak robią tf i pdi; 0.21.0 — zgoda przypięta do wersji artefaktu: opcjonalne `artifact_sha256` (SHA-256 bajtów pliku) i `artifact_commit` w `gate.requested` oraz `artifact_sha256` w `gate.decided` — odbiorca odrzuca zgodę na artefakt zmieniony po wysłaniu prośby, nadawca przed następną fazą porównuje skrót z bieżącym artefaktem; zgodnie wstecz; 0.20.0 — ocena ryzyka zmiany (DV2, [plan budowy suity §3d](https://github.com/dbqm45/pdi/blob/main/docs/plan-budowy-suity.md)): opcjonalne `risk` w `gate.requested` (`level`: `low` / `medium` / `high`, `items` z obszarem, plikiem i powodem, `files`, `base`) — deterministyczna ocena fabryki (`tf risk`), doradcza: nie zmienia, przez które bramki przechodzi zmiana; zgodnie wstecz; 0.19.0 — terminy i decyzje tymczasowe (N2, [plan budowy suity §3b](https://github.com/dbqm45/pdi/blob/main/docs/plan-budowy-suity.md)): opcjonalne `reversibility` w decyzji i w `decision.recorded` (`local` / `broad` — łatwa do cofnięcia, `one_way` — trudna) i `provisional` (decyzja tymczasowa: opcja rekomendowana albo domyślna po terminie, do potwierdzenia; nigdy przy `one_way`); w pytaniach `gate.requested` i `decision.proposed` opcjonalne `reversibility`, `closes_at` (termin zamknięcia, UTC), `default_option` (opcja domyślna po terminie) i `asked` (pytani o zdanie, `actor`); bez `closes_at` obowiązuje termin z operating modelu odbiorcy; `tools/check_contract.py` pilnuje, że pola są takie same w decyzji, zdarzeniu i pytaniach; zgodnie wstecz; 0.18.0 — agent jako podmiot suity (DI4, [ADR 17 §2.6](https://github.com/dbqm45/pdi/blob/main/docs/17-tozsamosc-suity.md)): `actor.kind` przyjmuje `agent`, a wtedy wymaga `id` (`sub` agenta w usłudze tożsamości) i nowego pola `owner` (`sub` człowieka odpowiedzialnego); opcjonalne `agent_id` w `run.started` obok nazwy persony `agent`; zgodnie wstecz; 0.17.0 — `source.kind` w decyzji przyjmuje też `tf` i `shipscope`: decyzję opublikowaną przez dowolną aplikację suity da się zapisać w indeksie (D2); `tools/check_contract.py` pilnuje, że każda aplikacja z `source` zdarzenia poza pdi ma swoją wartość; 0.16.0 — pochodzenie decyzji (D1, [plan budowy suity §3a](https://github.com/dbqm45/pdi/blob/main/docs/plan-budowy-suity.md)): opcjonalne pole `origin` (`app`, `scope`, `local_id`; opcjonalnie `path`, `commit`, `url`) w decyzji i w `decision.recorded`, reguła idempotencji w [`decision-record.md`](decision-record.md) §8; każda aplikacja suity może publikować swoje decyzje; 0.15.1 — bez zmian w schematach: przykład w `decision-record.md` i tytuły schematów niosą bieżącą wersję (w 0.15.0 przykład został na 0.14.0); sprawdza to teraz `tools/check_contract.py`; 0.15.0 — przebiegi agentów dla tablicy DI Team (T1): zdarzenia `run.started` (`run`, `phase`, `started_by`, `trigger`: `manual` / `pdi` / `schedule`; opcjonalnie `agent`, `repo`, `budget_usd`) i `run.finished` (`run`, `phase`, `outcome`: `done` / `failed` / `cancelled` / `waiting_gate`; opcjonalnie koszt, czas, `review`: stan przeglądu PR z `status`, `ai_verdict`, `risk`, `reviewer`), opcjonalne `run`, `started_by` i `activity` w `run.progress`; wspólne definicje `actor` (kto uruchomił: `name`, `kind`, opcjonalnie `id` z usługi tożsamości) i `pr_review`; 0.14.0 — format Decision Record w decyzji: znacznik `record: decision`, `schema`
i `contract_version` (DR1) oraz pola z MADR `consequences` (skutki `good` / `bad` / `neutral`) i `confirmation`
(`how`, `kind`, `ref`: jak sprawdzić, że decyzję wykonano; DR4) — [propozycja](https://github.com/dbqm45/pdi/blob/main/docs/propozycja-decision-record.md);
0.13.0 — opcjonalne pole `second_review` w `gate.requested` (`status`, `reason`,
`provider`, `model`, `same_vendor`, `cost_usd`, `findings_total`, `blocking`, `contradictions`: streszczenie
drugiego przeglądu artefaktu przed B2 i B3, N1; tf wysyłał je od 5.64, a pdi 0.12.0 odrzucał prośbę kodem 400);
0.12.0 — opcjonalne pole `targets` w planie wydania
(`coverage`, `mutation`, `performance`, `evaluations`: cele zmiany zapisywane przez architekta `tomasza`
w fazie `architecture` i zatwierdzane przez człowieka na B3; Z7b-1a, DZ6, DZ7, N4) i opcjonalne pole
`targets_status` w `readiness.changed` (`overall`, `checked_at`, `details`: ci_for_sdlc raportuje wynik celów
przed B4, Z7b-1b); 0.11.0 — opcjonalne pole `answers` w decyzji (`[{question, answer}]`: odpowiedzi
człowieka na pytania z `## Pytania do bramki`, Z1, PRB-3); 0.10.0 — `source.kind: meeting` w decyzji (decyzje z transkrypcji spotkań, A5);
0.9.0 — format tabeli ramek w `design.md` (etap 07 Design, F6): konwencje, schemat
odczytanej tabeli, parser referencyjny `pdi.design`; 0.8.0 — eksport rekonstrukcji z kodu (format tf → ci_for_sdlc, F2) i wydania kontraktu
jako tagi `contract-v<wersja>`; 0.7.0 — zdarzenie `decision.recorded` (decyzja podjęta w aplikacji nadawcy do zapisu
w rejestrze pdi, A2b, decyzja D-A2) i `source.kind: ci_for_sdlc` w decyzji; 0.6.0 — rekomendacja triażu zgłoszenia (schemat przeniesiony z tf, F3);
0.5.0 — poziomy autonomii (polityka, pola decyzji, zdarzenia skrzynki i postępu pracy
agenta; DA1, DA2), `source_reported_at` w nagłówku zmiany (lead time od zgłoszenia w ShipScope); 0.4.0 — historyjka z kryteriami (G2), plan wydania (G1), nowe pola cięcia,
`release` w `feature.released`, zdarzenie `release.stage_changed`, zestaw wzorcowy kształtu historyjki, konwencje;
0.3.0 — zgłoszenie, artefakt zmiany, cięcie, zdarzenia, wspólny wzorzec klucza;
0.2.0 — pole `project` w decyzji; 0.1.0 — schemat decyzji.

| Plik | Obiekt | Gdzie żyje | Przykład |
|---|---|---|---|
| [`decision.schema.json`](decision.schema.json) | decyzja `DEC` (pola: [dokument 14 §4.1](https://github.com/dbqm45/pdi/blob/main/docs/14-pdi-standalone.md#41-schemat-decyzji-contractdecisionschemajson)) | rejestr pdi; nagłówki wpisów w `changes/CHG-n/decisions.md` | [`examples/decision.json`](examples/decision.json) |
| [`decision-record.md`](decision-record.md) | **Decision Record** — specyfikacja pliku decyzji: rozpoznanie po `record: decision`, znacznik, nazwa pliku, katalogi, zastąpienia, pochodzenie i idempotencja w suicie, wersjonowanie; walidator `pdi-validate` | każdy plik decyzji, także poza pdi | przykład w §12 |
| [`problem.schema.json`](problem.schema.json) | zgłoszenie `PRB`: kto nie może czego → skutek, stan triażu | baza pdi | [`examples/problem.json`](examples/problem.json) |
| [`change.schema.json`](change.schema.json) | nagłówek YAML artefaktu w `docs/project/changes/CHG-n/` (nagłówek tf + `change`, `source`, od 0.5.0 opcjonalnie `source_reported_at`, `tasks`) | repo zmiany | [`examples/change.json`](examples/change.json) |
| [`task.schema.json`](task.schema.json) | cięcie `TSK` z rodzicem `CHG` | `plan.md` zmiany | [`examples/task.json`](examples/task.json) |
| [`event.schema.json`](event.schema.json) | koperta zdarzenia i treść dla każdego typu | wymiana między projektami | `examples/event-*.json` |
| [`story.schema.json`](story.schema.json) | historyjka `US-n` (albo klucz z Jiry) ze scenariuszami `AC-n` w formacie `gwt`, `ears` albo `free`, źródłem kryterium i przyjętymi ustaleniami z komentarzy zgłoszenia (0.46.0, AN12) | eksport z tf, konektor repo ci_for_sdlc | [`examples/story.json`](examples/story.json) |
| [`release-plan.schema.json`](release-plan.schema.json) | plan wydania zmiany: MVP z miarą, linie `R1…Rn` z cięciami, flagi z etapami udostępniania; od 0.12.0 opcjonalnie `targets` (cele zmiany: pokrycie, mutacje, wydajność, ewaluacje AI) | `changes/CHG-n/release.yaml` | [`examples/release-plan.json`](examples/release-plan.json) i [`examples/release-plan-ai.json`](examples/release-plan-ai.json) |
| [`autonomy.schema.json`](autonomy.schema.json) | polityka autonomii organizacji: typ decyzji → poziom 0–3, okno weta, warunek, progi obniżenia i podniesienia | konfiguracja organizacji (zmiana polityki to decyzja człowieka) | [`examples/autonomy.json`](examples/autonomy.json) |
| [`gate-policy.schema.json`](gate-policy.schema.json) | polityka bramek organizacji: reguły, które mogą przepuścić B1, B2 albo design-review po oknie weta, w trybie `shadow` albo `active`, z przykładami „musi zostać u człowieka” (0.48.0, DV2 część 2) | rejestr DI Decision (`gate-policy.yaml`; zmiana to decyzja człowieka typu `policy.gates`) | [`examples/gate-policy.json`](examples/gate-policy.json) |
| [`triage-recommendation.schema.json`](triage-recommendation.schema.json) | rekomendacja triażu `PRB`: stan pdi z polami, których wymaga, i stan tf z tabeli mapowania; decyzję podejmuje człowiek w pdi | wyjście triażu tf (`triage_pdi.py recommend`) dla pdi | [`examples/triage-recommendation.json`](examples/triage-recommendation.json) |
| [`service-catalog.schema.json`](service-catalog.schema.json) | katalog usług i właścicieli organizacji: usługa → właściciel (i zastępca) → zależności → repozytoria (0.33.0, AN4) | konfiguracja organizacji; czytają DI Channels, DI Release i DI Decision | [`examples/service-catalog.json`](examples/service-catalog.json) |
| [`operating-model.schema.json`](operating-model.schema.json) | model operacyjny: decydent i zastępca per typ decyzji, termin, właściciel usługi (0.36.0, N1, AC3); `$defs.state` i `$defs.update` to odczyt i zapis przez konsolę suity | DI Decision (`operating-model.yaml` w rejestrze); konsola suity przez API pdi | [`examples/operating-model.json`](examples/operating-model.json) |
| [`channels-settings.schema.json`](channels-settings.schema.json) | zasady powiadomień DI Channels: godziny ciszy, zatwierdzający zapasowy, obserwowane kanały, propozycje (0.37.0, AC4); `$defs.state` i `$defs.update` to odczyt i zapis przez konsolę suity | DI Channels (plik w katalogu stanu); konsola suity przez GET i PUT `/api/suite/channels-settings` | [`examples/channels-settings.json`](examples/channels-settings.json) |
| [`applications.schema.json`](applications.schema.json) | aplikacje suity dla osoby w organizacji: adres i czy osoba ma w niej rolę, do przełącznika aplikacji (0.38.0, W5) | odpowiedź usługi tożsamości dla aplikacji suity | [`examples/applications.json`](examples/applications.json) |
| [`ai-inventory.schema.json`](ai-inventory.schema.json) | inwentarz systemów AI organizacji: wpis `ai-system` z właścicielem, miejscem działania, klasą ryzyka według Aktu o AI, klasami danych i źródłami (0.39.0, AN15) | plik w rejestrze DI Decision (obok `service-catalog.yaml`); później DI AI Registry | [`examples/ai-inventory.json`](examples/ai-inventory.json) |
| [`model-connection.schema.json`](model-connection.schema.json) | połączenie organizacji z modelem: adres gatewaya albo API dostawcy, sposób uwierzytelnienia, wykryty protokół, model domyślny i szybki, ostatni odczyt listy i wyniki „Sprawdź model”; bez klucza (0.40.0, AN14, DS5) | usługa tożsamości (DI Identity), przy organizacji; aplikacje czytają przez `GET /api/suite/model-connection` | [`examples/model-connection.json`](examples/model-connection.json) |
| [`agent-audit-event.schema.json`](agent-audit-event.schema.json) | wpis dziennika działań agenta: kto, czyj, jakim modelem i narzędziem, co zmienił, kto zatwierdził (0.39.0, AN15) | eksport fabryki (JSON Lines) przyjmowany przez DI Decision; później DI AI Registry | [`examples/agent-audit-event.json`](examples/agent-audit-event.json) |
| [`agent-permissions.schema.json`](agent-permissions.schema.json) | macierz uprawnień agentów organizacji: agent → system → poziom `none` / `read` / `propose` / `execute`, wiersz `*` dla pozostałych (0.45.0, AN16) | usługa tożsamości suity (DI Identity), kopia w fabryce (`.tf/config/permissions.yaml`) | [`examples/agent-permissions.json`](examples/agent-permissions.json) |
| [`incident.schema.json`](incident.schema.json) | incydent produkcyjny: ważność, otwarcie i rozwiązanie (MTTR), wdrożenie i zmiana przed nim, reakcja z decyzji, raport (0.41.0, AN2) | rejestr DI Decision (`incidents/INC-n.json`) | [`examples/incident.json`](examples/incident.json) |
| [`connections-summary.schema.json`](connections-summary.schema.json) | stan połączeń aplikacji z narzędziami zewnętrznymi dla organizacji (0.29.0) | odpowiedź aplikacji dla konsoli suity | [`examples/connections-summary.json`](examples/connections-summary.json) |
| [`reconstruction.schema.json`](reconstruction.schema.json) | eksport rekonstrukcji z kodu: reguły, wymagania i słownik z dowodami `plik:linia` (format `tf-reconstruction`, wersja 1) | `docs/project/00-reconstruction/reconstruction.json` w repo produktu; pisze tf (`recon_export.py`), czyta ci_for_sdlc (konektor rekonstrukcji) | [`examples/reconstruction.json`](examples/reconstruction.json) |
| [`design-links.schema.json`](design-links.schema.json) | tabela ramek z `design.md`: wymaganie → ścieżka → stan → ramka Figmy (`file_key`, `node_id`); `missing` i `not_applicable` z uwagą | `docs/project/changes/CHG-n/design.md`; pisze tf (faza design), czyta ci_for_sdlc (konektor repo) | [`examples/design.md`](examples/design.md) → [`examples/design-links.json`](examples/design-links.json) |
| [`fixtures/story-shape/`](fixtures/story-shape/README.md) | zestaw wzorcowy reguł STORY i AC: historyjki, oczekiwane wyniki, wspólne słownictwo | testy tf i ci_for_sdlc | — |
| [`fixtures/comment-noise/`](fixtures/comment-noise/README.md) | reguły i przypadki filtra szumu w komentarzach zgłoszenia przed modelem: boty, same potwierdzenia, zmiany statusu, cytaty, podpisy, limity (0.46.0, AN12) | testy tf i ci_for_sdlc | — |
| [`fixtures/gate-policy/cases.json`](fixtures/gate-policy/cases.json) | werdykty reguł polityki bramek (`pass` albo `human`) dla przykładowej polityki: bramki spoza polityki, brak oceny, `high`, kategorie stałej listy suity, repozytoria (0.48.0, DV2 część 2) | testy pdi i tf | — |
| [`fixtures/applies-to/cases.json`](fixtures/applies-to/cases.json) | przypadki dopasowania wzorców `applies_to.paths` do ścieżek plików i wzorce, które schemat odrzuca (0.22.0, [`decision-record.md`](decision-record.md) §4a) | testy pdi, tf i ci_for_sdlc | — |

Walidacja w Pythonie: `from pdi import contract; contract.errors("problem", obj)` (pusta lista = poprawny);
nazwy: `decision`, `problem`, `change`, `task`, `event`, `story`, `release_plan`, `autonomy`,
`triage_recommendation`, `reconstruction`, `design_links`. Tabela z `design.md`: `from pdi.design import
parse_design_md`.

Zgodność wstecz: 0.39.0 dodaje tylko dwa nowe schematy; 0.33.0 dodaje tylko nowy schemat; 0.17.0 dodaje tylko dwie wartości `source.kind` w decyzji; 0.16.0 dodaje tylko pole opcjonalne `origin` (w decyzji i w `decision.recorded`); 0.15.0 dodaje tylko nowe typy zdarzeń i pola opcjonalne `run.progress` (odbiorca, który nie zna `run.started` i `run.finished`, może je odrzucić albo pominąć); 0.14.0 dodaje tylko pola opcjonalne decyzji (`record`, `schema`, `contract_version`, `consequences`, `confirmation`); 0.13.0 dodaje tylko pole opcjonalne (`gate.requested.second_review`); 0.12.0 dodaje tylko pola opcjonalne (`release_plan.targets` i `readiness.changed.targets_status`);
0.11.0 dodaje tylko pole opcjonalne; 0.9.0 dodaje nowy schemat i konwencję; 0.8.0 dodaje tylko nowy schemat; 0.7.0 dodaje tylko nowy typ zdarzenia i wartość `source.kind`; 0.6.0 dodaje tylko nowy schemat; wszystkie pola dodane w 0.5.0 są opcjonalne, a zdarzenia
z `contract_version` 0.4.0–0.6.0 dalej przechodzą walidację. Zestaw wzorcowy `fixtures/story-shape/` ma wersję 0.4.0 — tę, w której zmienił się ostatnio.

## Cele zmiany (`targets`, 0.12.0, decyzje [DZ6 i DZ7](https://github.com/dbqm45/pdi/blob/main/docs/decyzje.md))

Plan wydania (`release.yaml`) może zawierać opcjonalne pole `targets` — mierzalne cele jakości zmiany, które
proponuje architekt (persona `tomasz` w tf) w fazie `architecture`, a człowiek zatwierdza na bramce B3. Cele są
sprawdzane przed B4 przez ci_for_sdlc (Z7b-1b) i zwracane do pdi w zdarzeniu `readiness.changed`
jako `targets_status`. Zmiana zatwierdzonych celów po B3 powinna być nową decyzją (`supersedes`), nie cichą
edycją pliku — pdi zapisuje kopię `approved_targets_at_b3` i porównuje ją przy
`approve-for-implementation`.

- **`coverage`** (N4): pokrycie zmienionych linii z jawnymi wyłączeniami (każde z powodem). Narzędzie jest polem
  tekstowym (nie enum), żeby schemat nie wyścigał się z narzędziami: dziś `pytest-cov`, `jest --coverage`.
- **`mutation`** (N4): próg testów mutacyjnych dla zmienionego kodu (`stryker` dla JS/TS, `mutmut` dla Pythona).
  Cały projekt trwa za długo — stąd `kind: changed_lines` domyślnie.
- **`performance`**: lista opcjonalnych budżetów wydajności dla zmienionych ścieżek — Z10e zapisuje tu p95 czasu
  odpowiedzi i budżet rozmiaru paczki.
- **`evaluations`** (DZ7): progi ewaluacji aplikacji AI (zestaw, metryka, próg minimalny). Obowiązkowość dla
  produktu AI pilnuje tf (persona `tomasz`), nie ten schemat — kontrakt nie zna typu produktu.

Pola `slo` (Z10a) i `accessibility` (Z10e) dojdą w swoich krokach jako opcjonalne pola `targets`; schemat
pozostawia dla nich miejsce, ale dziś je odrzuca (żeby nie wślizgnęły się po cichu).

## Wydania i kopie u konsumentów (od 0.8.0)

- **Jedno źródło:** schematy edytuje się tylko tu. Po wejściu zmiany `contract/` na `main` workflow
  `contract-release.yml` zakłada tag `contract-v<wersja>` (wersja z `contract.json`). Tag jest niezmienny — nowa treść
  wymaga nowej wersji.
- **Konsumenci** (tf, ci_for_sdlc) trzymają kopie potrzebnych plików przypięte do wersji, bo działają bez dostępu do
  pdi (skrypty tf u użytkownika, serwer ci_for_sdlc). Kopie są **generowane** skryptem synchronizacji z tagu i nigdy
  nie edytowane ręcznie; CI konsumenta sprawdza, że są bajt w bajt równe plikom z tagu.
- Aktualizacja u konsumenta: zmiana wersji w pliku przypięcia, uruchomienie synchronizacji, testy, PR.

## Poziomy autonomii (0.5.0, decyzje [DA1 i DA2](https://github.com/dbqm45/pdi/blob/main/docs/decyzje.md))

| Poziom | Nazwa | Co się dzieje |
|---|---|---|
| 3 | człowiek | decyzja czeka w skrzynce; bez kliknięcia nic się nie dzieje |
| 2 | automat z wetem | automat przygotowuje decyzję i wykona ją po oknie weta; człowiek może zatrzymać |
| 1 | automat z logiem | automat wykonuje od razu; wpis w rejestrze i w osi zdarzeń |
| 0 | automat po cichu | tylko czynności bez skutków dla produktu |

- **Każdy typ startuje na poziomie 3.** Obniżenie: co najmniej 95% szkiców zatwierdzonych bez zmian w ostatnich
  30 decyzjach typu (`contract.json` → `autonomy.lower_when`), zawsze jako decyzja człowieka. Powrót wyżej, gdy odsetek
  poprawek przekroczy 10% (`raise_when`). Polityka organizacji może nadpisać progi per typ.
- **Typy chronione** (`triage`, `scope.r1`, `release.go`, `outcome.assessment`, `review.sensitive`, `migration`,
  `incident.response`, od 0.48.0 `policy.gates`) mają w `autonomy.schema.json` wymuszony poziom 3.
- **Polityka bramek** (0.48.0, [`gate-policy.schema.json`](gate-policy.schema.json)) obniża do poziomu 2 tylko bramki
  B1, B2 i design-review, regułą przyjętą przez człowieka; decyzja takiej bramki ma `authority: policy`. B3,
  approve-for-implementation, B4 i B5 zawsze czekają na człowieka.
- **Decyzja** dostaje: `decision_type` (klucz z kropkami; katalog znanych typów w `contract.json` → `autonomy.decision_types`,
  organizacja może dodać własne), `automation` (tylko decyzje automatu: poziom 0–2, `rule`, `veto_until` — wymagane
  na poziomie 2, `vetoed_by`), `draft_edited` (czy człowiek zmienił szkic AI; wymaga `drafted_by: ai`) i źródło
  `console`. Odsetek akceptacji liczy się z `drafted_by: ai` i `draft_edited`.

## Konwencje (0.4.0) — wartości domyślne do czasu decyzji DG1–DG7

`contract.json` → `conventions` (plan G1/G2 §2; decyzje jeszcze nieprzyjęte, zmiana decyzji zmienia tylko wartości):

| Konwencja | Domyślnie | Decyzja |
|---|---|---|
| Format kryteriów akceptacji | `gwt`; dozwolone `ears` i `free` | DG1 |
| Słowa kluczowe | EN: Given/When/Then/And/But; PL: Zakładając (że), Mając / Gdy, Kiedy, Jeżeli, Jeśli / Wtedy / Oraz, I / Ale — `fixtures/story-shape/vocabulary.json` | DG2 |
| Linia wydania w Jirze | etykieta z prefiksem `release:` (np. `release:R1`); konfigurowalne: etykieta, fixVersion, pole | DG4 |
| Plan wydania w repo | osobny plik `changes/CHG-n/release.yaml` | DG6 |

Schemat planu wydania sprawdza strukturę. Spójność (`mvp.release` wśród linii, zbiór TSK zgodny z `plan.md`, flaga
z etapami i `remove_by`) sprawdzają tf (`check`) i ci_for_sdlc (REL-001…008).

### Projekt zmiany: tabela ramek w `design.md` (0.9.0, `conventions.design`)

Pierwsza tabela z nagłówkiem `Wymaganie | Ścieżka | Stan | Ramka | Uwagi` (albo `Requirement | Journey | State |
Frame | Notes`). Stan z `conventions.design.states` (te same co `UiState` w ci_for_sdlc). Ramka: link do figma.com
z `node-id` (ramka, nie cały plik), `brak` / `missing` albo `nie dotyczy` / `n/a` — przy dwóch ostatnich uwaga
z powodem lub pytaniem jest wymagana. Odczytana postać: `design-links.schema.json`. Wzorzec dla parserów tf
i ci_for_sdlc: `examples/design.md` daje dokładnie `examples/design-links.json` (sprawdza to też `pdi.design`).
Domyślnie projektant robi ramki, a agent je dopasowuje; szkic ramek przez agenta tylko na żądanie (D-F1).

## Identyfikatory ([D3](https://github.com/dbqm45/pdi/blob/main/docs/decyzje.md))

- Kształt klucza jak w Jirze: `^[A-Z][A-Z0-9]+-[0-9]+$` (`contract.json` → `key_pattern`). ShipScope wyciąga takie
  klucze z commitów bez zmiany parsera.
- Domyślne prefiksy: `PRB`, `CHG`, `TSK`, `DEC` (`contract.json` → `prefixes`), konfigurowalne per organizacja.
- **Ograniczenie:** schematy sprawdzają kształt klucza, nie prefiks (bo prefiks jest konfigurowalny). To, że w polu
  `change` stoi klucz zmiany, a nie zgłoszenia, sprawdza kod, który zna konfigurację organizacji.
- Numeracja globalna; zera wiodące tylko w nazwach plików (`DEC-0001` = `DEC-1`).

## Stany zgłoszenia i mapowanie na tf

Stany biznesowe pdi — **R7, przyjęte 2026-10-23** ([decyzje](https://github.com/dbqm45/pdi/blob/main/docs/decyzje.md)). pdi jest źródłem prawdy o stanie
zgłoszenia. tf zostaje przy swoich stanach (etykiety zgłoszeń na GitHubie); **tłumaczenie tylko na granicy, według tej
tabeli**: gdy tf wykonuje triaż dla pdi (F3), jego rekomendacja jest wyrażona stanem pdi z kontraktu. `parked`
i `duplicate` tf tylko rekomenduje; decyzję i pilnowanie progu powrotu przejmuje pdi.

| Stan pdi | Wymaga | Stan tf `proc-issue-triage` |
|---|---|---|
| `new` | — | `needs-triage` |
| `clarifying` | — | `needs-info` |
| `ready_for_triage` | — | `needs-triage` (po wzbogaceniu) |
| `accepted` | `change` (utworzona zmiana) | `ready-for-agent` albo `ready-for-human` |
| `rejected` | `rejection_reason` z listy (+ `rejection_note`) | `wontfix` |
| `parked` | `return_when` (próg powrotu) | brak odpowiednika — w tf `needs-triage` z etykietą `deferred` |
| `duplicate` | `duplicate_of` | `wontfix` (z linkiem do oryginału) |

Rekomendacja triażu (`triage-recommendation.schema.json`, od 0.6.0) ma ten sam stan i te same pola co zgłoszenie
(test pilnuje list): `clarifying` z pytaniami, `accepted` z briefem i wykonawcą (`agent` → `ready-for-agent`,
`human` → `ready-for-human`; bez `change` — zmianę tworzy pdi po decyzji), `rejected` z powodem
(`out_of_scope_recorded` także z plikiem `.out-of-scope/*.md`), `parked` z progiem powrotu, `duplicate`
z oryginałem. `tf_state` musi zgadzać się z tabelą wyżej.

Powody odrzucenia: `out_of_strategy`, `works_as_designed`, `cost_disproportionate`, `already_exists`, `no_code` (od 0.24.0: rozwiązanie bez developmentu, z obiektem `no_code`),
`out_of_scope_recorded` (wpis w `.out-of-scope/` tf), `other`.

## Zdarzenia

| Typ | Wysyła | Treść (wymagane) |
|---|---|---|
| `problem.accepted` | pdi | `problem`, `change`, `decision` |
| `gate.requested` | tf, ci_for_sdlc | `change`, `gate`, `summary` |
| `gate.decided` | pdi | `change`, `gate`, `outcome` (`approved` / `changes_requested` / `rejected`), `decision` |
| `readiness.changed` | ci_for_sdlc | `change`, `readiness` (`ready` / `not_ready` / `drift`) |
| `feature.released` | ShipScope | `change`, `released_at` (od 0.4.0 opcjonalnie `release`: R1 wydane = MVP u ludzi) |
| `metric.breached` | tf (pasma kontrolne) | `metric`, `value`, `threshold` |
| `release.stage_changed` | ShipScope | `change`, `flag`, `to_stage` (opcjonalnie `release`, `from_stage`, `rollout` 0–100) — od 0.4.0 |
| `decision.proposed` | pdi, ci_for_sdlc, tf | `decision_type`, `level` (0–3), `summary`; na poziomie 2 także `veto_until` — od 0.5.0 |
| `decision.auto_applied` | pdi | `decision`, `decision_type`, `level` (0–2) — od 0.5.0 |
| `decision.vetoed` | pdi | `decision_type`, `vetoed_by` — od 0.5.0 |
| `decision.recorded` | każda aplikacja suity (dziś ci_for_sdlc) | `decision_type`, `ref`, `statement`, `decided_by`, `drafted_by`; od 0.25.0 opcjonalnie `decided_by_id` (`sub` osoby z tożsamości suity); od 0.16.0 `origin` (pochodzenie i klucz idempotencji, [`decision-record.md`](decision-record.md) §8); opcjonalnie `draft_edited` (człowiek) albo `automation` (automat, nigdy oba), `evidence` (cytaty), `supersedes`, `url`, `change`, `problem`. Decyzja już podjęta u nadawcy; pdi zapisuje ją w rejestrze i odpowiada numerem `DEC` — od 0.7.0 |
| `problem.reported` | di-channels | `kind` (`problem` / `idea`), `title`, `who`, `cannot`, `impact`, `reporter`, `channel` (`slack` / `teams`), `source_url`; opcjonalnie `category`, `workaround`, `frequency`, `proposed_solution` — od 0.31.0 |
| `run.started` | tf | `run`, `phase`, `started_by` (`name`, `kind`: `human` / `automation`, opcjonalnie `id`), `trigger` (`manual` / `pdi` / `schedule`) — od 0.15.0 |
| `run.progress` | tf | `phase`, `status` (`started` / `in_progress` / `waiting_gate` / `done` / `failed`); opcjonalnie `cost_usd`, `budget_usd` — od 0.5.0; `run`, `started_by`, `activity` (co agent robi teraz, bez treści promptów) — od 0.15.0 |
| `run.finished` | tf | `run`, `phase`, `outcome` (`done` / `failed` / `cancelled` / `waiting_gate`); opcjonalnie `cost_usd`, `duration_s`, `review` (PR: `url`, `status`, `ai_verdict`, `risk`, `reviewer`) — od 0.15.0 |
| `decision.basis_invalidated` | pdi | `decision`, `assumption`, `signal`, `attention_level` (0–3) — przyjęte 2026-10-23 ([dokument 12 §4.2](https://github.com/dbqm45/pdi/blob/main/docs/12-zmiana-kierunku-sdlc.md#42-nowe-zdarzenie-w-kontrakcie)), używane od F5 |
| `incident.opened` | monitor (ogólny podpisany webhook), pdi | `source_id`, `title`, `severity` (`sev1`–`sev4`), `opened_at`, `detected_by`; opcjonalnie `incident`, `detected_at`, `services`, `environment`, `deployment`, `change`, `url` — od 0.41.0 |
| `incident.resolved` | monitor, pdi | pola `incident.opened` i `resolved_at`; opcjonalnie `response`, `report` — od 0.41.0 |

Każde zdarzenie: `id` (do deduplikacji), `type`, `occurred_at` (UTC, `RRRR-MM-DDTGG:MM:SSZ`), `source`,
`contract_version`, `payload`.

## Artefakt zmiany

Nagłówek pozostaje „prostym YAML” jak w tf `core-project-record` (`klucz: wartość`, `klucz: [a, b]`), bez obiektów
zagnieżdżonych. Szczegóły cięć są w treści `plan.md`; w nagłówku tylko lista `tasks`.
