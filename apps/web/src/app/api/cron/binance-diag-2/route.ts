// DIAGNÓSTICO TEMPORAL: misma ruta que binance-diag, con otra URL para un cron nuevo. Borrar con ella.
// Next.js no acepta configuración de segmento reexportada, por eso dynamic y maxDuration se declaran aquí.

export { GET } from "../binance-diag/route";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
