SET lock_timeout = '5s';

-- ═══════════════════════════════════════════════════════════════════════════
-- Borradores de Salvi (decisión del usuario, 2026-12-15). Nada de esto queda
-- aprobado: la calculadora no lo usa hasta que quien valida dosis apruebe la
-- ficha o corrija sus tramos. Si la ficha ya existe, no se toca.
-- ═══════════════════════════════════════════════════════════════════════════

-- Nombres que son el mismo principio activo (sólo los que existen en los productos).
INSERT INTO public.dosis_equivalencias (nombre, canonico, estado, origen)
SELECT DISTINCT m.m, p.canon, 'propuesta', 'salvi'
  FROM (VALUES
   ('PARACETAMOL','^(ACETAMINOFEN|PARACETAMOL)$'),
   ('AMOXICILINA','^AMOXICILINA( TRIHIDRATO| TRIHIDRATADA| SODICA)?$'),
   ('ACIDO CLAVULANICO','^(ACIDO CLAVULANICO|CLAVULANATO (DE )?POTASI(O|CO)|POTASIO CLAVULANATO)$'),
   ('AZITROMICINA','^AZITROMICINA( DIHIDRATO| DIHIDRATADA| MONOHIDRATO| ANHIDRA)?$'),
   ('CETIRIZINA','^(CETIRIZINA( HCL| DICLORHIDRATO| CLORHIDRATO| DIHIDROCLORURO)?|DICLORHIDRATO DE CETIRIZINA|CLORHIDRATO DE CETIRIZINA)$'),
   ('CLORFENIRAMINA','^(CLORFENIRAMINA|CLORFENIRAMIDA|CLORFERIRAMINA)( MALEATO)?$|^MALEATO DE CLORFENIRAMINA$'),
   ('DEXCLORFENIRAMINA','^(DEXCLORFENIRAMINA( MALEATO)?|MALEATO DE DEXCLORFENIRAMINA)$'),
   ('AMBROXOL','^(AMBROXOL( CLORHIDRATO| HCL)?|CLORHIDRATO DE AMBROXOL)$'),
   ('CARBOCISTEINA','^(CARBOCISTEINA|CARBOXIMETILCISTEINA|CARBOXIMETILCISTENIA|S-CARBOXIMETILCISTEINA)$'),
   ('TRIMETOPRIM','^(TRIMETOPRIM|TRIMETOPRIMA)$'),
   ('CEFALEXINA','^CEFALEXINA( MONOHIDRATO| MONOHIDRATADA)?$'),
   ('CEFADROXILO','^CEFADROXILO( MONOHIDRATO| MONOHIDRATADO)?$'),
   ('SALBUTAMOL','^(SALBUTAMOL( SULFATO)?|SULFATO DE SALBUTAMOL)$'),
   ('DIFENHIDRAMINA','^(DIFENHIDRAMINA( CLORHIDRATO| HCL)?|CLORHIDRATO DE DIFENHIDRAMINA)$'),
   ('PREDNISOLONA','^PREDNISOLONA( FOSFATO SODICO| ACETATO)?$|^FOSFATO SODICO DE PREDNISOLONA$'),
   ('CEFIXIMA','^CEFIXIMA( TRIHIDRATO)?$'),
   ('ONDANSETRON','^(ONDANSETRON|ONDANSETRONA)( CLORHIDRATO| HCL)?( DIHIDRATO)?$|^CLORHIDRATO DE ONDANSETRON$'),
   ('MONTELUKAST','^MONTELUKAST( SODICO)?$'),
   ('FEXOFENADINA','^(FEXOFENADINA( CLORHIDRATO| HCL)?|CLORHIDRATO DE FEXOFENADINA)$'),
   ('GUAIFENESINA','^(GUAIFENESINA|GUAYACOLATO DE GLICERILO|GLICERIL GUAYACOLATO)$'),
   ('DEXTROMETORFANO','^(DEXTROMETORFANO|DEXTROMETORFAN)( BROMHIDRATO| HBR| HIDROBROMURO)?$|^BROMHIDRATO DE DEXTROMETORFANO$'),
   ('', '^(VEHICULO CBP|CBP|VEHICULO C\.?B\.?P\.?)$')
  ) p(canon, re)
  JOIN (SELECT DISTINCT upper(regexp_replace(btrim(public.f_unaccent(a.nombre)), '\s+', ' ', 'g')) AS m
          FROM public.product_active_principles a) m ON m.m ~ p.re
 WHERE m.m <> p.canon
ON CONFLICT (nombre) DO NOTHING;

-- Las fichas.
INSERT INTO public.dosis_fichas (clave, estado, origen, fuente, notas)
SELECT f.clave, 'borrador_salvi', 'salvi', f.fuente,
       'Borrador de Salvi con dosis pediátricas de referencia, vía oral. Verificar cada tramo contra la fuente antes de aprobar.'
  FROM (VALUES
   ('PARACETAMOL', 'OMS, Formulario Modelo para Niños 2010; BNF for Children (paracetamol)'),
   ('IBUPROFENO', 'BNF for Children (ibuprofeno)'),
   ('AMOXICILINA', 'BNF for Children (amoxicilina); AAP, otitis media aguda'),
   ('ACIDO CLAVULANICO + AMOXICILINA', 'BNF for Children (co-amoxiclav)'),
   ('AZITROMICINA', 'BNF for Children (azitromicina)'),
   ('LORATADINA', 'BNF for Children (loratadina)'),
   ('CETIRIZINA', 'BNF for Children (cetirizina)'),
   ('CLORFENIRAMINA', 'BNF for Children (clorfenamina)'),
   ('DEXCLORFENIRAMINA', 'Ficha técnica de dexclorfeniramina (AEMPS)'),
   ('AMBROXOL', 'Ficha técnica de ambroxol (AEMPS)'),
   ('CARBOCISTEINA', 'BNF for Children (carbocisteína)'),
   ('SIMETICONA', 'Ficha técnica de simeticona; BNF for Children (simeticona)'),
   ('SULFAMETOXAZOL + TRIMETOPRIM', 'BNF for Children (co-trimoxazol)'),
   ('CEFALEXINA', 'BNF for Children (cefalexina)'),
   ('CEFADROXILO', 'BNF for Children (cefadroxilo)'),
   ('CLARITROMICINA', 'BNF for Children (claritromicina)'),
   ('NITAZOXANIDA', 'Ficha técnica de nitazoxanida (FDA, Alinia)'),
   ('ALBENDAZOL', 'OMS, Formulario Modelo para Niños 2010 (albendazol)'),
   ('MEBENDAZOL', 'OMS, Formulario Modelo para Niños 2010 (mebendazol)'),
   ('SALBUTAMOL', 'BNF for Children (salbutamol oral)'),
   ('DIFENHIDRAMINA', 'Ficha técnica de difenhidramina (FDA, uso sin receta)'),
   ('PREDNISOLONA', 'BNF for Children (prednisolona, crisis de asma)'),
   ('CEFIXIMA', 'BNF for Children (cefixima)'),
   ('ONDANSETRON', 'Guías de gastroenteritis aguda pediátrica (ESPGHAN) y ficha de ondansetrón'),
   ('MONTELUKAST', 'BNF for Children (montelukast)'),
   ('FEXOFENADINA', 'Ficha técnica de fexofenadina (FDA)'),
   ('DESLORATADINA', 'BNF for Children (desloratadina)'),
   ('ACICLOVIR', 'BNF for Children (aciclovir, varicela)'),
   ('GUAIFENESINA', 'Ficha técnica de guaifenesina (FDA, uso sin receta)'),
   ('DEXTROMETORFANO', 'Ficha técnica de dextrometorfano (FDA, uso sin receta)')
  ) f(clave, fuente)
ON CONFLICT (clave) DO NOTHING;

-- Los tramos: edad en meses, peso en kg; NULL = sin límite.
INSERT INTO public.dosis_reglas (clave, edad_min_meses, edad_max_meses, peso_min_kg, peso_max_kg, modo, mg, mg_hasta,
                                 tomas_dia, dias, max_toma_mg, max_dia_mg, max_dia_mg_kg, molecula_ref, via, notas, fuente,
                                 estado, origen)
SELECT t.clave, t.emin, t.emax, t.pmin, t.pmax, t.modo, t.mg, t.mgh, t.tomas, t.dias, t.mtoma, t.mdia, t.mdiakg, t.ref, 'oral',
       t.notas, f.fuente, 'borrador', 'salvi'
  FROM (VALUES
   -- clave, edad min, edad max, peso min, peso max, modo, mg, mg hasta, tomas/día, días, máx toma, máx día, máx día/kg, molécula ref, notas
   ('PARACETAMOL', 1, 143, NULL, NULL, 'mg_kg', 10, 15, 4, NULL, 1000, 4000, 60, NULL, 'Cada 4 a 6 horas, máximo 4 tomas al día. Menores de 1 mes, sólo con indicación del médico.'),
   ('PARACETAMOL', 144, NULL, NULL, NULL, 'fija', 500, 1000, 4, NULL, 1000, 4000, NULL, NULL, 'Cada 4 a 6 horas, máximo 4 g al día.'),
   ('IBUPROFENO', 3, 143, 5, NULL, 'mg_kg', 5, 10, 3, NULL, 400, 2400, 30, NULL, 'Cada 6 a 8 horas, con comida. No en deshidratación ni en varicela.'),
   ('IBUPROFENO', 144, NULL, NULL, NULL, 'fija', 200, 400, 3, NULL, 400, 1200, NULL, NULL, 'Cada 6 a 8 horas, con comida.'),
   ('AMOXICILINA', 1, 143, NULL, 39.9, 'mg_kg', 15, 30, 3, 7, 1000, 3000, NULL, NULL, 'Cada 8 horas (40 a 90 mg/kg al día según la infección; otitis: dosis alta). Duración de 5 a 10 días según el médico.'),
   ('AMOXICILINA', 1, 143, 40, NULL, 'fija', 500, 1000, 3, 7, 1000, 3000, NULL, NULL, 'Cada 8 horas. Duración según el médico.'),
   ('AMOXICILINA', 144, NULL, NULL, NULL, 'fija', 500, 1000, 3, 7, 1000, 3000, NULL, NULL, 'Cada 8 horas. Duración según el médico.'),
   ('ACIDO CLAVULANICO + AMOXICILINA', 3, 143, NULL, 39.9, 'mg_kg', 12.5, 22.5, 2, 7, 875, 1750, NULL, 'AMOXICILINA', 'Dosis por amoxicilina, cada 12 horas, para presentaciones 7:1 (400/57). Con 4:1 (250/62.5) el médico ajusta a cada 8 horas.'),
   ('ACIDO CLAVULANICO + AMOXICILINA', 3, 143, 40, NULL, 'fija', 875, NULL, 2, 7, 875, 1750, NULL, 'AMOXICILINA', 'Dosis por amoxicilina, cada 12 horas.'),
   ('ACIDO CLAVULANICO + AMOXICILINA', 144, NULL, NULL, NULL, 'fija', 875, NULL, 2, 7, 875, 1750, NULL, 'AMOXICILINA', 'Dosis por amoxicilina, cada 12 horas.'),
   ('AZITROMICINA', 6, 143, NULL, 44.9, 'mg_kg', 10, NULL, 1, 3, 500, 500, NULL, NULL, 'Una vez al día por 3 días.'),
   ('AZITROMICINA', 6, 143, 45, NULL, 'fija', 500, NULL, 1, 3, 500, 500, NULL, NULL, 'Una vez al día por 3 días.'),
   ('AZITROMICINA', 144, NULL, NULL, NULL, 'fija', 500, NULL, 1, 3, 500, 500, NULL, NULL, 'Una vez al día por 3 días.'),
   ('LORATADINA', 24, 143, NULL, 29.9, 'fija', 5, NULL, 1, NULL, 5, 5, NULL, NULL, 'Una vez al día. Menores de 2 años, sólo con indicación del médico.'),
   ('LORATADINA', 24, 143, 30, NULL, 'fija', 10, NULL, 1, NULL, 10, 10, NULL, NULL, 'Una vez al día.'),
   ('LORATADINA', 144, NULL, NULL, NULL, 'fija', 10, NULL, 1, NULL, 10, 10, NULL, NULL, 'Una vez al día.'),
   ('CETIRIZINA', 6, 23, NULL, NULL, 'fija', 2.5, NULL, 1, NULL, 2.5, 5, NULL, NULL, 'Una vez al día; de 12 a 23 meses el médico puede darla cada 12 horas.'),
   ('CETIRIZINA', 24, 71, NULL, NULL, 'fija', 2.5, NULL, 2, NULL, 2.5, 5, NULL, NULL, 'Cada 12 horas.'),
   ('CETIRIZINA', 72, 143, NULL, NULL, 'fija', 5, NULL, 2, NULL, 5, 10, NULL, NULL, 'Cada 12 horas.'),
   ('CETIRIZINA', 144, NULL, NULL, NULL, 'fija', 10, NULL, 1, NULL, 10, 10, NULL, NULL, 'Una vez al día.'),
   ('CLORFENIRAMINA', 12, 23, NULL, NULL, 'fija', 1, NULL, 2, NULL, 1, 2, NULL, NULL, 'Cada 12 horas. Menores de 2 años, sólo con indicación del médico.'),
   ('CLORFENIRAMINA', 24, 71, NULL, NULL, 'fija', 1, NULL, 4, NULL, 1, 6, NULL, NULL, 'Cada 4 a 6 horas, máximo 6 mg al día.'),
   ('CLORFENIRAMINA', 72, 143, NULL, NULL, 'fija', 2, NULL, 4, NULL, 2, 12, NULL, NULL, 'Cada 4 a 6 horas, máximo 12 mg al día.'),
   ('CLORFENIRAMINA', 144, NULL, NULL, NULL, 'fija', 4, NULL, 4, NULL, 4, 24, NULL, NULL, 'Cada 4 a 6 horas, máximo 24 mg al día.'),
   ('DEXCLORFENIRAMINA', 24, 71, NULL, NULL, 'fija', 0.5, NULL, 4, NULL, 0.5, 3, NULL, NULL, 'Cada 4 a 6 horas. No en menores de 2 años.'),
   ('DEXCLORFENIRAMINA', 72, 143, NULL, NULL, 'fija', 1, NULL, 4, NULL, 1, 6, NULL, NULL, 'Cada 4 a 6 horas.'),
   ('DEXCLORFENIRAMINA', 144, NULL, NULL, NULL, 'fija', 2, NULL, 4, NULL, 2, 12, NULL, NULL, 'Cada 4 a 6 horas.'),
   ('AMBROXOL', 0, 23, NULL, NULL, 'fija', 7.5, NULL, 2, NULL, 7.5, 15, NULL, NULL, 'Cada 12 horas. Menores de 2 años, sólo con indicación del médico.'),
   ('AMBROXOL', 24, 71, NULL, NULL, 'fija', 7.5, NULL, 3, NULL, 7.5, 22.5, NULL, NULL, 'Cada 8 horas.'),
   ('AMBROXOL', 72, 143, NULL, NULL, 'fija', 15, NULL, 3, NULL, 15, 45, NULL, NULL, 'Cada 8 a 12 horas.'),
   ('AMBROXOL', 144, NULL, NULL, NULL, 'fija', 30, NULL, 3, NULL, 30, 90, NULL, NULL, 'Cada 8 horas los primeros 2 a 3 días; después cada 12 horas.'),
   ('CARBOCISTEINA', 24, 59, NULL, NULL, 'fija', 62.5, 125, 4, NULL, 125, 500, NULL, NULL, 'Cada 6 horas. No en menores de 2 años.'),
   ('CARBOCISTEINA', 60, 143, NULL, NULL, 'fija', 250, NULL, 3, NULL, 250, 750, NULL, NULL, 'Cada 8 horas.'),
   ('CARBOCISTEINA', 144, NULL, NULL, NULL, 'fija', 750, NULL, 3, NULL, 750, 2250, NULL, NULL, 'Cada 8 horas; al mejorar, 1.5 g al día repartidos.'),
   ('SIMETICONA', 0, 23, NULL, NULL, 'fija', 20, NULL, 4, NULL, 20, 240, NULL, NULL, 'Con las comidas, hasta 4 veces al día.'),
   ('SIMETICONA', 24, 143, NULL, NULL, 'fija', 40, NULL, 4, NULL, 40, 480, NULL, NULL, 'Después de las comidas y al acostarse.'),
   ('SIMETICONA', 144, NULL, NULL, NULL, 'fija', 40, 125, 4, NULL, 125, 500, NULL, NULL, 'Después de las comidas y al acostarse.'),
   ('SULFAMETOXAZOL + TRIMETOPRIM', 2, 143, NULL, 39.9, 'mg_kg', 4, NULL, 2, 7, 160, 320, NULL, 'TRIMETOPRIM', 'Dosis por trimetoprim, cada 12 horas. No en menores de 2 meses.'),
   ('SULFAMETOXAZOL + TRIMETOPRIM', 2, 143, 40, NULL, 'fija', 160, NULL, 2, 7, 160, 320, NULL, 'TRIMETOPRIM', 'Dosis por trimetoprim, cada 12 horas.'),
   ('SULFAMETOXAZOL + TRIMETOPRIM', 144, NULL, NULL, NULL, 'fija', 160, NULL, 2, 7, 160, 320, NULL, 'TRIMETOPRIM', 'Dosis por trimetoprim, cada 12 horas.'),
   ('CEFALEXINA', 1, 143, NULL, 39.9, 'mg_kg', 6.25, 12.5, 4, 7, 500, 2000, NULL, NULL, 'Cada 6 horas (25 a 50 mg/kg al día).'),
   ('CEFALEXINA', 1, 143, 40, NULL, 'fija', 250, 500, 4, 7, 500, 2000, NULL, NULL, 'Cada 6 horas.'),
   ('CEFALEXINA', 144, NULL, NULL, NULL, 'fija', 250, 500, 4, 7, 500, 2000, NULL, NULL, 'Cada 6 horas.'),
   ('CEFADROXILO', 1, 143, NULL, 39.9, 'mg_kg', 15, NULL, 2, 7, 1000, 2000, NULL, NULL, 'Cada 12 horas (30 mg/kg al día).'),
   ('CEFADROXILO', 1, 143, 40, NULL, 'fija', 500, 1000, 2, 7, 1000, 2000, NULL, NULL, 'Cada 12 horas.'),
   ('CEFADROXILO', 144, NULL, NULL, NULL, 'fija', 500, 1000, 2, 7, 1000, 2000, NULL, NULL, 'Cada 12 horas.'),
   ('CLARITROMICINA', 6, 143, NULL, 39.9, 'mg_kg', 7.5, NULL, 2, 7, 500, 1000, NULL, NULL, 'Cada 12 horas.'),
   ('CLARITROMICINA', 6, 143, 40, NULL, 'fija', 250, 500, 2, 7, 500, 1000, NULL, NULL, 'Cada 12 horas.'),
   ('CLARITROMICINA', 144, NULL, NULL, NULL, 'fija', 250, 500, 2, 7, 500, 1000, NULL, NULL, 'Cada 12 horas.'),
   ('NITAZOXANIDA', 12, 47, NULL, NULL, 'fija', 100, NULL, 2, 3, 100, 200, NULL, NULL, 'Cada 12 horas por 3 días, con comida.'),
   ('NITAZOXANIDA', 48, 143, NULL, NULL, 'fija', 200, NULL, 2, 3, 200, 400, NULL, NULL, 'Cada 12 horas por 3 días, con comida.'),
   ('NITAZOXANIDA', 144, NULL, NULL, NULL, 'fija', 500, NULL, 2, 3, 500, 1000, NULL, NULL, 'Cada 12 horas por 3 días, con comida.'),
   ('ALBENDAZOL', 12, 23, NULL, NULL, 'fija', 200, NULL, 1, 1, 200, 200, NULL, NULL, 'Dosis única para lombrices intestinales comunes. Otras parasitosis, según el médico.'),
   ('ALBENDAZOL', 24, NULL, NULL, NULL, 'fija', 400, NULL, 1, 1, 400, 400, NULL, NULL, 'Dosis única para lombrices intestinales comunes. Otras parasitosis, según el médico.'),
   ('MEBENDAZOL', 12, NULL, NULL, NULL, 'fija', 100, NULL, 2, 3, 100, 200, NULL, NULL, 'Cada 12 horas por 3 días (o 500 mg en dosis única).'),
   ('SALBUTAMOL', 1, 23, NULL, NULL, 'mg_kg', 0.1, NULL, 3, NULL, 2, 8, NULL, NULL, 'Cada 6 a 8 horas. En crisis de asma se prefiere inhalado.'),
   ('SALBUTAMOL', 24, 71, NULL, NULL, 'fija', 1, 2, 3, NULL, 2, 8, NULL, NULL, 'Cada 6 a 8 horas.'),
   ('SALBUTAMOL', 72, 143, NULL, NULL, 'fija', 2, NULL, 3, NULL, 2, 8, NULL, NULL, 'Cada 6 a 8 horas.'),
   ('SALBUTAMOL', 144, NULL, NULL, NULL, 'fija', 2, 4, 3, NULL, 4, 16, NULL, NULL, 'Cada 6 a 8 horas.'),
   ('DIFENHIDRAMINA', 24, 71, NULL, NULL, 'fija', 6.25, NULL, 4, NULL, 6.25, 37.5, NULL, NULL, 'Cada 4 a 6 horas. No en menores de 2 años.'),
   ('DIFENHIDRAMINA', 72, 143, NULL, NULL, 'fija', 12.5, 25, 4, NULL, 25, 150, NULL, NULL, 'Cada 4 a 6 horas.'),
   ('DIFENHIDRAMINA', 144, NULL, NULL, NULL, 'fija', 25, 50, 4, NULL, 50, 300, NULL, NULL, 'Cada 4 a 6 horas.'),
   ('PREDNISOLONA', 12, 143, NULL, NULL, 'mg_kg', 1, 2, 1, 3, 40, 40, NULL, NULL, 'Una vez al día por 3 días en crisis de asma. Otras indicaciones, según el médico.'),
   ('PREDNISOLONA', 144, NULL, NULL, NULL, 'fija', 40, 50, 1, 5, 50, 50, NULL, NULL, 'Una vez al día por 5 días en crisis de asma. Otras indicaciones, según el médico.'),
   ('CEFIXIMA', 6, 143, NULL, 49.9, 'mg_kg', 8, NULL, 1, 7, 400, 400, NULL, NULL, 'Una vez al día.'),
   ('CEFIXIMA', 6, 143, 50, NULL, 'fija', 400, NULL, 1, 7, 400, 400, NULL, NULL, 'Una vez al día.'),
   ('CEFIXIMA', 144, NULL, NULL, NULL, 'fija', 400, NULL, 1, 7, 400, 400, NULL, NULL, 'Una vez al día.'),
   ('ONDANSETRON', 6, 143, 8, 14.9, 'fija', 2, NULL, 1, 1, 2, 2, NULL, NULL, 'Dosis única para el vómito en la diarrea. Más dosis, según el médico.'),
   ('ONDANSETRON', 6, 143, 15, 29.9, 'fija', 4, NULL, 1, 1, 4, 4, NULL, NULL, 'Dosis única para el vómito en la diarrea. Más dosis, según el médico.'),
   ('ONDANSETRON', 6, 143, 30, NULL, 'fija', 8, NULL, 1, 1, 8, 8, NULL, NULL, 'Dosis única para el vómito en la diarrea. Más dosis, según el médico.'),
   ('MONTELUKAST', 6, 71, NULL, NULL, 'fija', 4, NULL, 1, NULL, 4, 4, NULL, NULL, 'Una vez al día, en la noche.'),
   ('MONTELUKAST', 72, 179, NULL, NULL, 'fija', 5, NULL, 1, NULL, 5, 5, NULL, NULL, 'Una vez al día, en la noche.'),
   ('MONTELUKAST', 180, NULL, NULL, NULL, 'fija', 10, NULL, 1, NULL, 10, 10, NULL, NULL, 'Una vez al día, en la noche.'),
   ('FEXOFENADINA', 6, 23, NULL, NULL, 'fija', 15, NULL, 2, NULL, 15, 30, NULL, NULL, 'Cada 12 horas.'),
   ('FEXOFENADINA', 24, 143, NULL, NULL, 'fija', 30, NULL, 2, NULL, 30, 60, NULL, NULL, 'Cada 12 horas.'),
   ('FEXOFENADINA', 144, NULL, NULL, NULL, 'fija', 60, NULL, 2, NULL, 60, 180, NULL, NULL, 'Cada 12 horas (o 180 mg una vez al día).'),
   ('DESLORATADINA', 6, 11, NULL, NULL, 'fija', 1, NULL, 1, NULL, 1, 1, NULL, NULL, 'Una vez al día.'),
   ('DESLORATADINA', 12, 71, NULL, NULL, 'fija', 1.25, NULL, 1, NULL, 1.25, 1.25, NULL, NULL, 'Una vez al día.'),
   ('DESLORATADINA', 72, 143, NULL, NULL, 'fija', 2.5, NULL, 1, NULL, 2.5, 2.5, NULL, NULL, 'Una vez al día.'),
   ('DESLORATADINA', 144, NULL, NULL, NULL, 'fija', 5, NULL, 1, NULL, 5, 5, NULL, NULL, 'Una vez al día.'),
   ('ACICLOVIR', 24, 143, NULL, 39.9, 'mg_kg', 20, NULL, 4, 5, 800, 3200, NULL, NULL, 'Varicela: cada 6 horas por 5 días, empezando en las primeras 24 horas. Herpes y otras, según el médico.'),
   ('ACICLOVIR', 24, 143, 40, NULL, 'fija', 800, NULL, 4, 5, 800, 3200, NULL, NULL, 'Varicela: cada 6 horas por 5 días.'),
   ('ACICLOVIR', 144, NULL, NULL, NULL, 'fija', 800, NULL, 5, 7, 800, 4000, NULL, NULL, 'Varicela: 5 veces al día por 7 días.'),
   ('GUAIFENESINA', 48, 71, NULL, NULL, 'fija', 50, 100, 6, NULL, 100, 600, NULL, NULL, 'Cada 4 horas. No en menores de 4 años.'),
   ('GUAIFENESINA', 72, 143, NULL, NULL, 'fija', 100, 200, 6, NULL, 200, 1200, NULL, NULL, 'Cada 4 horas.'),
   ('GUAIFENESINA', 144, NULL, NULL, NULL, 'fija', 200, 400, 6, NULL, 400, 2400, NULL, NULL, 'Cada 4 horas.'),
   ('DEXTROMETORFANO', 72, 143, NULL, NULL, 'fija', 15, NULL, 4, NULL, 15, 60, NULL, NULL, 'Cada 6 a 8 horas. Menores de 6 años, sólo con indicación del médico.'),
   ('DEXTROMETORFANO', 144, NULL, NULL, NULL, 'fija', 30, NULL, 4, NULL, 30, 120, NULL, NULL, 'Cada 6 a 8 horas.')
  ) t(clave, emin, emax, pmin, pmax, modo, mg, mgh, tomas, dias, mtoma, mdia, mdiakg, ref, notas)
  JOIN public.dosis_fichas f ON f.clave = t.clave AND f.origen = 'salvi' AND f.estado = 'borrador_salvi'
 WHERE NOT EXISTS (SELECT 1 FROM public.dosis_reglas r WHERE r.clave = t.clave);
