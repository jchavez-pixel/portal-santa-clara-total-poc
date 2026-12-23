// Solo valores públicos. Nunca incluir sb_secret, service_role ni contraseñas.
window.BETA_CONFIG = {
  SUPABASE_URL: "https://jlcwxjstxpzrhjgokfwj.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: (window.SUPERVISOR_CONFIG || {}).SUPABASE_PUBLISHABLE_KEY, // Reutiliza la de supervisor-beta/config.js
  ALIAS_DOMAIN: "accesos.totalsf.com.pe"
};
