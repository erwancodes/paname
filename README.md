<div align="center">

<img src="docs/screenshots/title.jpg" alt="PANAME — Paris, sans foi ni loi" width="100%">

# PANAME

**Paris, sans foi ni loi.** Un jeu d'action en monde ouvert dans Paris, en 3D, qui se joue directement dans le navigateur.

Conduis, vole des voitures, braque la banque, sème la police, seul ou à plusieurs.

### [▶ Jouer sur paname.erwanx.com](https://paname.erwanx.com)

![Three.js](https://img.shields.io/badge/Three.js-0.187-000?logo=threedotjs)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-8-646cff?logo=vite&logoColor=white)
![Cloudflare](https://img.shields.io/badge/Cloudflare-Workers%20%2B%20Durable%20Objects-f38020?logo=cloudflare&logoColor=white)
![Blender](https://img.shields.io/badge/Blender-mod%C3%A8les%203D-e87d0d?logo=blender&logoColor=white)

</div>

---

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/eiffel.jpg" alt="La tour Eiffel depuis le Champ-de-Mars"></td>
    <td width="50%"><img src="docs/screenshots/champs-elysees.jpg" alt="Une sportive sur les Champs-Élysées, face à l'Arc de Triomphe"></td>
  </tr>
  <tr>
    <td align="center"><sub>La tour Eiffel depuis le Champ-de-Mars</sub></td>
    <td align="center"><sub>Les Champs-Élysées, avec l'Arc de Triomphe au bout</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/police.jpg" alt="Course-poursuite avec la police"></td>
    <td width="50%"><img src="docs/screenshots/banque.jpg" alt="L'entrée de la Banque de Paris et son coffre-fort"></td>
  </tr>
  <tr>
    <td align="center"><sub>3 étoiles : la police est sur tes traces</sub></td>
    <td align="center"><sub>La Banque de Paris et son coffre-fort</sub></td>
  </tr>
</table>

## Le jeu

Paris en monde ouvert, sur environ 2 km × 1,8 km : la Seine et ses quais, la tour Eiffel, le Champ-de-Mars, le Trocadéro, l'Étoile et l'Arc de Triomphe, les Champs-Élysées, la Concorde, les Tuileries, le Louvre et sa pyramide. Les rues portent leurs vrais noms, et les quartiers s'affichent quand on les traverse.

- **Conduite :** citadines, berlines, taxis, sportives, supercars, pick-up, motos, bus, fourgons, voitures de police, ambulances et camions de pompiers. On vole n'importe quel véhicule (touche F), on en éjecte le conducteur, et on allume la sirène des véhicules d'urgence (G).
- **Combat :** poings, batte, pistolet, Uzi, fusil à pompe, fusil d'assaut, fusil de précision, lance-roquettes, grenades et cocktails Molotov. Les voitures brûlent, explosent et laissent une épave, et le Molotov met le feu au sol.
- **Police :** de 1 à 5 étoiles. Les voitures de police trouvent leur chemin dans les rues, s'arrêtent près de toi et déposent leurs agents, qui se mettent à couvert, tirent en rafales et te cherchent autour de ta dernière position connue. À 3 étoiles, barrages en travers de la route. À 4 étoiles, le van du SWAT et l'hélicoptère.
- **Secours :** les ambulances viennent réanimer les victimes et les pompiers éteignent les voitures et les feux. Au volant d'une ambulance volée, E près d'un corps le réanime (+100 €).
- **Une ville vivante :** des passants qui marchent, joggent, s'assoient sur les bancs et aux terrasses des cafés, des pigeons qui s'envolent quand on approche, et une circulation qui respecte les feux.

### Date : une vie de famille

Aborde un passant dans la rue (E), réussis la conversation, puis enchaîne les rendez-vous, les cadeaux (fleurs, chocolats, bijou), l'emménagement dans ton appartement, la demande en mariage et jusqu'à trois enfants. Ta moitié et tes enfants t'attendent à la maison, et tes potes les voient aussi en multijoueur. **P** ouvre le téléphone pour les appeler. La famille est sauvegardée dans le navigateur.

### Braquages

<img src="docs/screenshots/braquage.jpg" alt="Braquage d'une supérette : le vendeur lève les mains" width="100%">

Huit lieux où l'on peut entrer, chacun avec sa propre pièce meublée :

| Lieu | Ce qu'on y fait |
| --- | --- |
| 🟢 **Appartement** | Se soigner et **sauvegarder** (argent et armes) en dormant. Impossible tant que la police te cherche. La porte se ferme (E), mais la police finit par l'enfoncer. |
| 🟠 **Supérettes** (×2) | Braquer le vendeur en le gardant en joue : 600 à 2 000 €, 2 étoiles. |
| 🔴 **Tabac** | Pareil, avec un autre décor. |
| 🟣 **Bijouterie** | Un butin plus gros : 3 000 à 6 000 €. |
| 🟡 **Banque de Paris** | **Le gros coup :** l'alarme se déclenche, le coffre s'ouvre au bout de 40 s, et les sacs de billets rapportent plus de 20 000 €. Attends-toi à 4 étoiles en sortant. |
| ⚫ **Armurerie** | Acheter armes et munitions. |
| 🎰 **Casino Lumière** | Machines à sous, roulette et blackjack, avec croupiers. La maison gagne toujours un peu. |

Une boutique braquée ferme ensuite pendant 3 minutes. En multijoueur, tes potes présents dans la banque participent au braquage.

### Multijoueur

Jusqu'à **16 joueurs par salon**, sans compte ni installation : tout le monde ouvre le même lien (`?room=nom-du-salon`) et c'est parti.

- Les passants, la circulation, la police et l'hélicoptère sont **partagés** entre les joueurs.
- **PvP** entre joueurs, avec kill feed et tableau des scores (Tab).
- Chat (T), avec un menu admin ouvert à tous en tapant **`/btw`** : soin, invincibilité, argent, toutes les armes, effacer la recherche, ajouter des étoiles, faire apparaître une voiture et se téléporter.

### Grande carte

<img src="docs/screenshots/carte.jpg" alt="La grande carte de Paris" width="100%">

**M** ouvre la carte de tout Paris : zoom à la molette, déplacement en glissant, et un clic pose une destination. La légende indique les hôpitaux, les commissariats et les huit lieux.

## Commandes

| Touche | Action | Touche | Action |
| --- | --- | --- | --- |
| `ZQSD` / `WASD` | Se déplacer / conduire | `Souris` | Caméra |
| `Maj` | Sprint | `Espace` | Sauter / frein à main |
| `Clic gauche` | Tirer | `Clic droit` | Viser (et braquer) |
| `1`–`9`, `0` / `Molette` | Changer d'arme | `R` | Recharger |
| `F` | Monter / voler un véhicule | `G` | Sirène (véhicule d'urgence) |
| `H` | Klaxon | `E` | Interagir (lit, porte, armurerie, casino, sacs, aborder quelqu'un) |
| `P` | Téléphone (Date) | | |
| `M` | Grande carte | `T` | Chat (`/btw` = menu admin) |
| `Tab` | Scores (multi) | `Échap` | Pause |

## Sous le capot

- **Rendu :** [Three.js](https://threejs.org) avec des ombres dynamiques, du brouillard et un ciel calculé. La ville est générée par code puis fusionnée en gros morceaux pour limiter les appels de dessin. Les voitures lointaines passent en version simplifiée, et le mobilier urbain a chacun sa distance d'affichage.
- **Modèles 3D :** les voitures, la tour Eiffel, l'Arc de Triomphe et l'hélicoptère sont construits par script dans **Blender** (`blender/build_assets.py`) puis exportés en `.glb`.
- **Physique :** arcade, écrite à la main, sans moteur physique : rien à télécharger en plus, et ça reste rapide.
- **Réseau :** un **Durable Object Cloudflare** par salon, qui se contente de relayer les messages en WebSocket. Chaque joueur simule les passants et les voitures de sa zone et les envoie aux autres, qui les affichent avec interpolation. Pas de serveur de jeu à faire tourner.
- **Hébergement :** un seul Worker Cloudflare sert à la fois le site et le multijoueur.

```
src/
  game/    joueur, véhicules, armes, police, passants, braquages, HUD, réseau, carte, menu admin
  world/   plan de Paris, ville, monuments, intérieurs, collisions
worker/    Worker Cloudflare + Durable Object « Room » (relais multijoueur)
blender/   script de génération des modèles 3D
public/    modèles .glb, sons
```

## Lancer en local

Il faut Node.js 20 ou plus récent.

```bash
npm install
npm run dev     # le jeu sur http://127.0.0.1:5173
npm run ws      # le relais multijoueur en local (wrangler dev, port 3037)
```

Vite redirige `/ws` vers le relais local. Pour jouer en solo, `npm run dev` suffit.

Paramètres d'URL utiles :

| Paramètre | Effet |
| --- | --- |
| `?room=salon` | Pré-remplit le salon multijoueur |
| `?h=18.5` | Fixe l'heure de la journée |
| `?god` | Mode invincible |

Autres scripts :

```bash
npm run build    # vérification TypeScript + build de production
npm run deploy   # build puis déploiement sur Cloudflare (wrangler)
npm run assets   # régénère les modèles 3D avec Blender (~15 min)
```

> `npm run assets` utilise le chemin de Blender écrit dans `package.json` : adapte-le à ta machine.

---

<div align="center">
<sub>Jeu de fiction. Violence réaliste, déconseillé aux moins de 18 ans.</sub>
</div>
