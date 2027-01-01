# Decision Record — specyfikacja pliku decyzji

**Wersja:** kontrakt 0.40.0 (format od 0.14.0, pochodzenie od 0.16.0, odwracalność od 0.19.0, `applies_to` od 0.22.0, `consulted` od 0.26.0, `escalation` od 0.27.0, `source.kind: agent` od 0.32.0, `authority` od 0.34.0, `authority: policy` od 0.48.0) · **Decyzje:** DR1–DR4 ([`docs/decyzje.md`](https://github.com/dbqm45/pdi/blob/main/docs/decyzje.md)) · **Schemat:**
[`decision.schema.json`](decision.schema.json) · **Walidator:** `pdi-validate` ·
**Uzasadnienie i porównanie z MADR:** [`docs/propozycja-decision-record.md`](https://github.com/dbqm45/pdi/blob/main/docs/propozycja-decision-record.md)

Decision Record (DR) to plik jednej decyzji, który każda aplikacja może rozpoznać i odczytać bez pdi. Słowa
„musi”, „nie może”, „powinien” i „może” mają znaczenie wymagań.

## 1. Plik

- Tekst UTF-8 z rozszerzeniem `.md`.
- Zaczyna się od nagłówka YAML: wiersz `---`, mapa YAML, wiersz `---`. Pod nagłówkiem jest treść w markdownie.
- **Nagłówek jest normatywny**, treść nie: treść to widok dla ludzi i może się różnić między aplikacjami
  (rejestr pdi generuje ją z nagłówka przy każdym zapisie). Aplikacja czytająca decyzję musi brać dane z nagłówka.
- Daty (`decided_at`, `review_by`) są tekstem `RRRR-MM-DD`. Czytający powinien przyjąć także datę YAML bez
  cudzysłowów (wynik ręcznej edycji) i traktować ją jak ten sam tekst.

## 2. Rozpoznanie

Plik `.md` jest Decision Record wtedy i tylko wtedy, gdy jego nagłówek ma pole `record` o wartości `decision`.
Pole `record` jest zarezerwowane dla rodzajów zapisu z tego kontraktu; dziś jedynym jest `decision`. Plik bez
pola `record` nie jest Decision Record, nawet jeśli leży w katalogu decyzji.

## 3. Znacznik

| Pole | Wymagane w DR | Wartość |
|---|---|---|
| `record` | tak | `decision` |
| `schema` | powinno | `https://github.com/dbqm45/pdi/contract/decision.schema.json` (`$id` schematu) |
| `contract_version` | powinno | wersja kontraktu (SemVer), według której zapisano plik, np. `0.14.0` |

Znacznik powinien stać na początku nagłówka. Rejestr pdi nadaje go sam przy każdym zapisie; w szkicu przysłanym
do pdi te pola są odrzucane. Pliki zapisane przed kontraktem 0.14.0 nie mają znacznika — `pdi-records migrate`
dopisuje go w miejscu.

## 4. Pola decyzji

Poza znacznikiem nagłówek musi przejść [`decision.schema.json`](decision.schema.json) w wersji z
`contract_version`. Wymagane: `id`, `statement`, `why`, `decided_at`, `decided_by`, `kind`, `source`, `status`,
`drafted_by`. Opisy pól: [dokument 14 §4.1](https://github.com/dbqm45/pdi/blob/main/docs/14-pdi-standalone.md#41-schemat-decyzji-contractdecisionschemajson)
i opisy w schemacie; od 0.14.0 także `consequences` (skutki `good` / `bad` / `neutral`) i `confirmation` (`how`,
`kind`, `ref`: jak sprawdzić, że decyzję wykonano). Od 0.19.0 opcjonalnie `reversibility` (`local`, `broad`, `one_way`) i `provisional` (decyzja tymczasowa, do
potwierdzenia przez decydenta; nie przy `one_way`). Od 0.22.0 opcjonalnie `applies_to` (§4a).
Od 0.25.0 opcjonalnie `decided_by_id`: `sub` osoby z tożsamości suity (DI Identity); `decided_by` zostaje nazwą
do wyświetlenia. Brak przy decyzji automatu i w decyzjach zapisanych przed 0.25.0.

Od 0.26.0 opcjonalnie `consulted`: kogo decydent zapytał o zdanie przed decyzją („Ask team”, DI Team T4) i co
każdy odpowiedział (`person_id`, `name`, `option`, `reason`; `option` i `reason` są `null`, gdy ktoś nie odpowiedział
do zamknięcia). Zapytani doradzają; decyzję podejmuje i podpisuje `decided_by`. Brak pola znaczy, że nikogo nie pytano.

Od 0.27.0 opcjonalnie `escalation`: decydent przekazał decyzję o tej jednej sprawie innej osobie („Escalate”, DI Team
T7; OM2 w pdi). Pola: kto eskalował (`by_id`, `by_name`), do kogo (`to_id`, `to_name`), dlaczego (`reason`) i kiedy
(`at`). Inaczej niż przy `consulted` zmienia się decydent: decyzję podejmuje i podpisuje adresat, więc `decided_by`
to zwykle `to_name`. Gdy adresat oddał sprawę, są też `returned_at` i `return_note`, a decyduje znów eskalujący. Brak
pola znaczy, że nie eskalowano.

Od 0.34.0 opcjonalnie `authority`: z jakiego tytułu zdecydował `decided_by` według operating modelu odbiorcy (N1):
`decider` — decydent tego typu decyzji, `deputy` — jego zastępca (w czasie zapisanej nieobecności decydenta albo po
terminie), `escalation` — adresat eskalacji (wtedy jest też `escalation`), `service_owner` — właściciel albo zastępca
usługi zmiany z katalogu usług (0.33.0), gdy operating model pozwala mu zatwierdzać. Od 0.48.0 także `policy`:
bramkę przepuściła reguła polityki bramek organizacji (`gate-policy.yaml`, przyjęta decyzją człowieka typu
`policy.gates`), nie człowiek ani agent; wtedy decyzja ma `automation` z poziomem 2, `rule` (identyfikator reguły),
`policy_version` (SHA-256 pliku polityki) i `veto_until`, do którego decydent bramki mógł ją zatrzymać. Brak pola
znaczy inną decyzję automatu, decyzję sprzed 0.34.0 albo odbiorcę bez operating modelu.

## 4a. Czego dotyczy decyzja (`applies_to`)

`applies_to` przypina decyzję do miejsc w kodzie: `paths` (wzorce ścieżek) i/lub `components` (nazwy komponentów
w kształcie `project`). Odbiorca, który pyta o decyzje dla zbioru plików, zwraca te, w których co najmniej jeden
wzorzec pasuje do co najmniej jednej ścieżki albo jedna z nazw komponentów jest równa podanej. Wzorzec:

- jest względny wobec korzenia repo projektu decyzji (`project`, `origin.scope`) i zakotwiczony w nim: `docs` nie
  pasuje do `src/docs/a.md`; dopasowanie w dowolnym miejscu daje `**/docs/**`;
- separatorem segmentów jest `/`; `*` to dowolne znaki w jednym segmencie, `?` — jeden znak, `**` jako cały
  segment — zero lub więcej segmentów; innych znaków specjalnych nie ma (`[`, `{` to zwykłe znaki);
- pasuje do pliku i do katalogu, w którym plik leży: `services/document-processing` obejmuje
  `services/document-processing/api/handler.py` (to samo co `services/document-processing/**`);
- rozróżnia wielkość liter; nie zaczyna się od `/` ani `./`, nie ma segmentów `.` i `..` ani znaku `\`.

Ścieżkę pliku przed dopasowaniem odbiorca zapisuje z `/` zamiast `\` i bez wiodącego `./`. Przypadki, które każda
implementacja musi spełnić: [`fixtures/applies-to/cases.json`](fixtures/applies-to/cases.json); implementacja
wzorcowa: `applies_to_match` w `tools/check_contract.py`.

## 5. Identyfikator i nazwa pliku

- `id` ma kształt klucza kontraktu (`^[A-Z][A-Z0-9]+-[0-9]+$`, prefiks decyzji domyślnie `DEC`, `contract.json`).
- Nazwa pliku musi być `<id>.md` (np. `DEC-0041.md`). Nazwy plików się nie zmienia (DR2).
- `id` musi być jednoznaczne w zbiorze decyzji (rejestrze, katalogu).

## 6. Katalogi

- **Rejestr pdi:** `decisions/<projekt>/<id>.md`, gdzie `<projekt>` to pole `project`; decyzje bez projektu
  w `decisions/_ogolne/`. Ręcznie przeniesiony plik dalej jest częścią rejestru; pole `project` jest źródłem prawdy.
- **Gdzie indziej** (repo projektu, eksport, inne aplikacje): dowolny katalog. Czytający rozpoznaje pliki po
  znaczniku (§2), nie po ścieżce.

## 7. Zastąpienie decyzji

- Decyzja zastąpiona ma `status: superseded` i `superseded_by: <id nowej>`; nowa ma `supersedes: <id starej>`.
- `status: superseded` wtedy i tylko wtedy, gdy jest `superseded_by`.
- Łańcuch musi być spójny w obie strony: jeśli A ma `superseded_by: B`, to B ma `supersedes: A`, i odwrotnie.
- Treści zastąpionej decyzji się nie zmienia; zmieniają się tylko `status` i `superseded_by`.
- Decyzji nie cofa się zmianą statusu. Decyzję wycofaną bez innej w jej miejsce (np. usunięto moduł, którego
  dotyczyła) zapisuje się jako nową decyzję, która ją zastępuje: ustalenie „wycofujemy DEC-n”, uzasadnienie, kto
  i kiedy. Stara dostaje `superseded`, jak przy każdym zastąpieniu. Status `reverted` był w schemacie do 0.22.0 bez
  opisanego znaczenia i nikt go nie nadawał; od 0.23.0 go nie ma.

## 8. Pochodzenie i publikowanie w suicie (od 0.16.0)

Każda aplikacja suity trzyma swoje decyzje u siebie; DI Decision (pdi) jest indeksem suity, nie drugim źródłem
prawdy ([plan budowy suity §3a](https://github.com/dbqm45/pdi/blob/main/docs/plan-budowy-suity.md)).

- **Pole `origin`** mówi, która aplikacja jest właścicielem decyzji i gdzie leży oryginał: `app` (te same wartości
  co `source` zdarzenia), `scope` (gdzie `local_id` jest jednoznaczny: repo `owner/name`, przestrzeń DI Definition,
  projekt), `local_id` (identyfikator u właściciela: `D-012`, `CHG-12/D1`, `PAY-12/COV-001`), opcjonalnie `path`,
  `commit`, `url`. Decyzja bez `origin` zapadła w DI Decision.
- **Publikowanie:** w suicie właściciel wysyła decyzję zdarzeniem `decision.recorded` z polem `origin`. `origin.app`
  musi być równe `source` zdarzenia — aplikacja publikuje tylko własne decyzje. Poza suitą nie wysyła nic.
- **Idempotencja:** kluczem decyzji w indeksie jest `origin.app` + `origin.scope` + `origin.local_id`.
  - To samo zdarzenie albo ta sama decyzja wysłana ponownie (np. zaległa po przerwie w łączności) z niezmienioną
    treścią nie tworzy nowego wpisu; indeks odpowiada tym samym numerem `DEC`.
  - Ta sama decyzja ze zmienioną treścią to nowa wersja od właściciela: indeks zapisuje ją jako nowy wpis, który
    zastępuje poprzedni (§7).
  - Treść to pola decyzji bez pól nadawanych przez indeks (`id`, `status`, `recorded_at`, `supersedes`,
    `superseded_by`, znacznik §3) i bez `origin.path`, `origin.commit` i `origin.url` — przeniesienie pliku albo
    nowy commit bez zmiany decyzji nie tworzą nowej wersji.
- **Zmiana tylko u właściciela:** wpis w indeksie zachowuje `origin`; aplikacja nie zmienia cudzej decyzji ani jej
  kopii, tylko publikuje nową wersję własnej.
- **Nadawcy sprzed 0.16.0** wysyłają `decision.recorded` bez `origin`; indeks rozpoznaje wtedy powtórzenie tylko po
  `id` zdarzenia. Nadawca powinien podawać `origin`; pole stanie się wymagane, gdy przejdą na nie wszyscy nadawcy.

## 9. Wersjonowanie

- Kontrakt jest wersjonowany według SemVer ([`README.md`](README.md)); w 0.x zmianę niezgodną wstecz oznacza druga
  liczba.
- Czytający może przyjąć plik z `contract_version` równym albo starszym niż jego kontrakt i sprawdzić go swoim
  schematem (pola dodawane są jako opcjonalne).
- Plik z `contract_version` nowszym niż kontrakt czytającego: czytający nie może twierdzić, że plik jest poprawny
  (może zawierać pola, których nie zna); powinien zgłosić potrzebę aktualizacji.

## 10. Sprawdzanie

`pdi-validate <plik|katalog>...` (pakiet pdi) sprawdza:
- w katalogu — wszystkie pliki `.md` rekurencyjnie; pliki bez pola `record` pomija; plik podany wprost musi być DR;
- w każdym DR — czytelny nagłówek, `record: decision`, `contract_version` nie nowszy niż walidator, zgodność
  ze schematem (§4), nazwę pliku (§5);
- między plikami — powtórzone `id` i spójność zastąpień (§7); brak wskazanej decyzji tylko przy sprawdzaniu
  całych katalogów.

Komunikaty podają plik i regułę, bez treści decyzji. Kod wyjścia 1 przy błędzie, 0 bez błędów (do CI).

## 11. Eksport do MADR

`pdi-records export-madr --out <katalog> [--project P] [--format 4|2]` zapisuje decyzje `kind: technical`
(`recorded`, `superseded`) jako ADR w formacie MADR 4.0.0 (domyślnie) albo 2.1.2 (dla narzędzi, które czytają
tylko ten układ): plik `NNNN-<slug>.md` z numeru decyzji. To widok dla ludzi i narzędzi ADR, nie Decision Record:
źródłem prawdy zostaje plik decyzji. Mapowanie pól: [propozycja §4.1](https://github.com/dbqm45/pdi/blob/main/docs/propozycja-decision-record.md#41-pole-po-polu),
plan: [`docs/plan-eksport-madr.md`](https://github.com/dbqm45/pdi/blob/main/docs/plan-eksport-madr.md).

## 12. Przykład

```markdown
---
record: decision
schema: https://github.com/dbqm45/pdi/contract/decision.schema.json
contract_version: 0.48.0
id: DEC-0041
statement: Bulk konfiguracja ładowarek zaczyna od zmiany taryfy.
why: Najczęstsza operacja w zgłoszeniach; restart i firmware mają inne ryzyka.
decided_at: '2026-10-23'
decided_by: po
kind: triage
project: control-tower
status: recorded
drafted_by: ai
draft_edited: false
source:
  kind: manual
applies_to:
  paths:
  - services/charger-config/**
consequences:
- text: Operator zmienia taryfę na wielu ładowarkach naraz zamiast po jednej.
  effect: good
- text: Restart i aktualizacja firmware czekają na kolejne cięcia.
  effect: bad
confirmation:
  how: Test e2e zmiany taryfy na 50 ładowarkach w jednej operacji
  kind: test
  ref: e2e/bulk-tariff.spec.ts
links:
  prb: PRB-34
  chg: CHG-12
---

# DEC-0041: Bulk konfiguracja ładowarek zaczyna od zmiany taryfy.

**Dlaczego:** Najczęstsza operacja w zgłoszeniach; restart i firmware mają inne ryzyka.
```
