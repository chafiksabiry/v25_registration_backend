#!/usr/bin/env node
/**
 * Recrée l'utilisateur MongoDB de la recette (`recette_app` sur `harx_recette`) disparu après le redéploiement automatique
 * du serveur « MongoDB » par Railway le 12/12/2026 à 15 h 21 UTC (« UserNotFound »).
 *
 * Ne touche QU'À cet utilisateur : aucune donnée n'est lue en écriture, aucune base n'est créée ni supprimée.
 * N'affiche jamais un mot de passe ni une adresse de connexion complète.
 *
 * Deux variables d'environnement, à charger sans les afficher :
 *   RECETTE_MONGODB_URI : la variable MONGODB_URI du service v25_registration_backend, environnement Recette
 *                         (on y lit l'utilisateur, son mot de passe et la base attendus) ;
 *   ADMIN_MONGO_URI     : la variable MONGO_PUBLIC_URL du service MongoDB (projet cooperative-clarity) — compte d'administration.
 *
 *   node scripts/restoreRecetteDbUser.js           # vérification seule : rien n'est modifié
 *   node scripts/restoreRecetteDbUser.js --apply   # crée l'utilisateur (ou remet son mot de passe s'il existe), puis teste la connexion
 */
import mongoose from 'mongoose';

const APPLY = process.argv.includes('--apply');
const EXPECTED_USER = 'recette_app';
const EXPECTED_DB = 'harx_recette';

export function parseMongoUri(uri) {
  const u = new URL(String(uri || '').replace(/^mongodb(\+srv)?:/, 'http:'));
  return {
    user: decodeURIComponent(u.username || ''),
    password: decodeURIComponent(u.password || ''),
    host: u.host,
    db: (u.pathname || '').replace(/^\//, '') || null,
    authSource: u.searchParams.get('authSource'),
  };
}

function fail(message) {
  console.error(`ÉCHEC : ${message}`);
  process.exit(1);
}

async function main() {
  const recetteUri = process.env.RECETTE_MONGODB_URI;
  const adminUri = process.env.ADMIN_MONGO_URI;
  if (!recetteUri || !adminUri) fail('RECETTE_MONGODB_URI et ADMIN_MONGO_URI doivent être définies.');

  const rec = parseMongoUri(recetteUri);
  const adm = parseMongoUri(adminUri);
  const recDb = rec.db || process.env.DB_NAME || null;
  const authDb = rec.authSource || recDb;

  console.log(`Recette : utilisateur « ${rec.user} », base « ${recDb} », base d'authentification « ${authDb} », serveur ${rec.host}`);
  console.log(`Administration : utilisateur « ${adm.user} », serveur ${adm.host}`);
  if (rec.user !== EXPECTED_USER) fail(`l'adresse de recette n'utilise pas l'utilisateur ${EXPECTED_USER}.`);
  if (recDb !== EXPECTED_DB || authDb !== EXPECTED_DB) fail(`la base de recette attendue est ${EXPECTED_DB}.`);
  if (!rec.password) fail("l'adresse de recette ne contient pas de mot de passe.");
  if (rec.host !== adm.host) fail('les deux adresses ne désignent pas le même serveur : arrêt par sécurité.');

  const admin = await mongoose.createConnection(adminUri, { serverSelectionTimeoutMS: 15000 }).asPromise();
  try {
    const { databases } = await admin.db.admin().listDatabases();
    console.log('Bases présentes sur le serveur (taille sur disque) :');
    for (const d of databases) console.log(`  - ${d.name} : ${(d.sizeOnDisk / 1024 / 1024).toFixed(1)} Mo`);

    const target = admin.useDb(EXPECTED_DB, { useCache: false }).db;
    const cols = await target.listCollections().toArray();
    const users = cols.some((c) => c.name === 'users') ? await target.collection('users').estimatedDocumentCount() : 0;
    console.log(`Base ${EXPECTED_DB} : ${cols.length} collections, ${users} comptes dans « users ».`);

    const info = await target.command({ usersInfo: EXPECTED_USER });
    const exists = Array.isArray(info.users) && info.users.length > 0;
    console.log(`Utilisateur ${EXPECTED_USER} : ${exists ? 'présent' : 'absent'}.`);

    if (!APPLY) {
      console.log(`Vérification seule. Relancez avec --apply pour ${exists ? 'remettre son mot de passe' : 'le créer'} (rôle readWrite sur ${EXPECTED_DB}).`);
      return;
    }

    if (exists) {
      await target.command({ updateUser: EXPECTED_USER, pwd: rec.password, roles: [{ role: 'readWrite', db: EXPECTED_DB }] });
      console.log(`Mot de passe et rôle de ${EXPECTED_USER} remis à jour.`);
    } else {
      await target.command({ createUser: EXPECTED_USER, pwd: rec.password, roles: [{ role: 'readWrite', db: EXPECTED_DB }] });
      console.log(`Utilisateur ${EXPECTED_USER} créé (readWrite sur ${EXPECTED_DB}).`);
    }
  } finally {
    await admin.close();
  }

  const check = await mongoose.createConnection(recetteUri, { serverSelectionTimeoutMS: 15000 }).asPromise();
  try {
    await check.db.command({ ping: 1 });
    const n = await check.db.collection('users').estimatedDocumentCount();
    console.log(`Connexion de la recette : OK (${n} comptes lisibles).`);
  } finally {
    await check.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => fail(err?.codeName || err?.message || String(err)));
}
