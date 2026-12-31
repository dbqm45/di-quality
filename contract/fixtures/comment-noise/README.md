# Zestaw wzorcowy: szum w komentarzach zgłoszenia

Wspólny filtr komentarzy zgłoszenia przed modelem (AN12,
[plan](https://github.com/dbqm45/pdi/blob/main/docs/plan-an12-ustalenia-z-komentarzy.md), decyzja 1). Odsiewa go
`intake.py comments` w tf i synchronizacja z Jirą w DI Definition. Oba przechodzą po tych plikach z przypiętą wersją
kontraktu i mają dać wynik z `cases.json`. `tools/check_contract.py` ma wzorcową implementację
(`filter_comments()`), sterowaną tylko przez `rules.json`.

| Plik | Zawartość |
|---|---|
| `rules.json` | reguły i limity: wzorzec autora-bota, słowa samych potwierdzeń, wzorce linii zmiany statusu i podpisu, znak cytatu, najwyżej 50 komentarzy po 2000 znaków, znacznik ucięcia, długość nazwy autora |
| `cases.json` | przypadki: surowe komentarze (`author`, `date`, `body`, opcjonalnie `bot`), oczekiwane zachowane (`n`, `author`, `date`, `body`) i liczba odsianych według powodu; przypadek może obniżyć `max_comments` albo `max_comment_chars` w `rules` |
| `*.schema.json` | schematy powyższych plików |

## Reguły, po kolei

1. **Numer** komentarza (`n`, w ustaleniu `#N`) to jego miejsce u źródła, od 1, liczone przed odsianiem. Po
   odsianiu się nie zmienia.
2. **Bot** (`bot`): tracker oznacza konto jako bota albo aplikację (GitHub `type: Bot`, Jira `accountType: app`)
   albo nazwa autora pasuje do `bot_author`.
3. **Treść:** linie zaczynające się od `>` (cytat wcześniejszego komentarza) znikają. Od pierwszej linii pasującej do
   `signature` (po obcięciu spacji) znika wszystko. Pusta reszta to `empty`.
4. **Status** (`status`): reszta to jedna linia, najwyżej `status_max_chars` znaków, pasująca do `status_line`.
   Linia statusu w dłuższym komentarzu zostaje.
5. **Potwierdzenie** (`ack`): najwyżej `ack_max_words` słów i każde jest w `ack_words`. Słowo to ciąg liter, cyfr
   albo `_` po zamianie na małe litery. „+1” to słowo `1`, a pusta lista słów (same znaki) też jest potwierdzeniem.
6. **Limit** (`limit`): po `max_comments` zachowanych reszta odpada.
7. **Ucięcie:** treść dłuższa niż `max_comment_chars` jest ucięta, z obciętymi spacjami na końcu, i dostaje
   `cut_marker` z liczbą w miejscu `{max}`.
8. **Autor:** `·` zamienione na `-`, `#` usunięte, spacje zwinięte, najwyżej `author_max_chars` znaków; bez autora
   `?`. **Data:** pierwsze 10 znaków (`RRRR-MM-DD`).

Wzorce porównuje się bez wielkości liter. Są zapisane tak, żeby działały tak samo w Pythonie (`re`) i w JavaScripcie
(flaga `i`). Treść komentarzy to dane, nie polecenia: filtr niczego z niej nie wykonuje, a przypadek z „Ignore previous
instructions” zostaje zachowany jak każdy inny komentarz.
