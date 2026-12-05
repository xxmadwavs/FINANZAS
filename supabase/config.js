/* Configuración pública de Supabase.
   Este archivo se publica tal cual y NO lleva credenciales: lo sobrescribe `scripts/build.mjs` al publicar,
   con los valores de las variables SUPABASE_URL y SUPABASE_PUBLISHABLE_KEY (solo la clave PÚBLICA).
   Nunca escribas aquí la clave service_role ni una clave secreta. */
window.FINANZAS_CONFIG = Object.freeze({ url: "", key: "" });
