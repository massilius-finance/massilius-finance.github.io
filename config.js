// Configuration publique du site Massilius.
// Ces valeurs ne sont PAS secrètes (la clé "anon" est faite pour être dans le navigateur :
// la sécurité vient des règles RLS de la base). Ne mets JAMAIS ici la clé "service_role".
window.MASSILIUS_CONFIG = {
  SUPABASE_URL: "https://xensdkdqlpfmwrdaitcq.supabase.co",      // ex. https://abcdefgh.supabase.co
  SUPABASE_ANON_KEY: "sb_publishable_EsLSJ2vkHajQMQ-bfgM5vg_fYBb5LtA", // Supabase > Project Settings > API > anon public
  DISCORD_INVITE: "https://discord.gg/NPPvYu5uTf", // lien d'invitation de ton serveur, affiché aux non-membres
  // Adresses publiques qui reçoivent les dons (laisse vide pour masquer).
  DONATE_EVM: "",          // ton adresse 0x… (Ethereum, Base, Arbitrum, BNB Chain…)
  DONATE_SOLANA: "G52bNFwcLvDoPs7AwHDJDRPttJrkQqF3uSN4Vsfnuzro",       // ton adresse Solana
};
