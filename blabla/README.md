# Bla Bla Bla

Erzählspiel für 3–5 Personen, entweder an einem Handy, das herumgereicht wird (nach dem ersten Öffnen auch ohne Internet), oder jeder am eigenen Handy (über Firebase).

- `game.js`: Spielregeln (ohne Anzeige). Test: `node tools/test.mjs`
- `cards.js`: die 84 Karten, eine Zeile pro Karte. Bei neuen Symbolen danach `tools/build-icons.mjs` ausführen.
- `ui.js`, `style.css`: Bildschirme und Aussehen
- `icons.js`, `font.woff2`: Fluent Emoji (MIT) und Grandstander (OFL), siehe `LICENSES.txt`

Die Bilder sind eigene Zusammenstellungen, nicht die Karten des Originalspiels von Djeco.

## Mehrere Handys

- `net.js`: Runden in der Firebase Realtime Database. `firebase/config.js` enthält die Adresse der Datenbank; ist sie leer, wird diese Spielweise nicht angeboten.
- `firebase/rules.json`: Zugriffsregeln, in der Firebase-Konsole unter Realtime Database > Regeln einfügen. Lesen und schreiben kann nur, wer den Code einer Runde kennt.
- Die App zeigt jedem nur die eigenen Karten. Technisch liegt der ganze Spielstand in der Runde, wer programmieren kann, könnte also schummeln.
- Eine Runde gilt 24 Stunden nach dem letzten Zug. Gelöscht wird sie, wenn die letzte Person sie verlässt oder das Handy, das sie eröffnet hat, eine neue eröffnet.
