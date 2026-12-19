VOLT FLIGHT – Combined catalog count
Compatible with the original Volt Flight integration and the previous catalog fix (tested on local copies).

1. Extract install-flight-combined-count.cjs into the root of your project, alongside server.js.
2. Run: node install-flight-combined-count.cjs --check
3. Run: node install-flight-combined-count.cjs
4. Run:
   git add public/index.html public/casino.html public/js/app.js services/voltFlight.js NexoAdminBG/games.html
   git commit -m "Combine Volt Flight catalog counts"
   git push origin main
5. After Render deploys, save the simulated count in the game admin, then refresh the homepage or casino.

API: /api/public/games/volt-flight (game.display_players)
Also included in /api/public/bootstrap (games entry for volt-flight).
The database players_online setting is preserved as simulated_players.
The public players_online field remains the actual number of participating real accounts in the current round.
display_players = actual participating accounts + simulated count.
Example: 67 simulated + 2 actual = 69 on the card.
The card displays a dot and the number only. The catalog includes a short notice that the count includes simulated players. Individual simulated entries remain identifiable inside the game.
Zero is now accepted in the admin field.
No environment variables or database migration are needed. No changes to wallets, bets, payment logic or other games.
The installer verifies source patterns and JS syntax before writing, and can safely be run twice.
