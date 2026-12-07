-- ============================================================
-- Nucleo OS Detailing · schema 007
-- Saca costo_objetivo_mensaje de pauta_config: un número fijo que cargás
-- vos mismo se convierte en una vara que no tiene que ver con el mercado
-- (el costo por mensaje en Meta sube y baja solo). En vez de comparar
-- contra un objetivo adivinado, Métricas va a mostrar la TENDENCIA del
-- costo por mensaje en el tiempo (decisión de Nahuel, 07/12/2026).
-- ============================================================

alter table public.pauta_config drop column if exists costo_objetivo_mensaje;

notify pgrst, 'reload schema';
