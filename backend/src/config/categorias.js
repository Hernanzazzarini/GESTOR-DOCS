// ÚNICO lugar donde se definen las categorías y sus tipos (RF-09).
// Para agregar una categoría o un tipo, sumá un objeto acá y reiniciá el servidor:
// el front end las pide a GET /api/categorias, así que no hay que tocarlo.
//
// - id:     va en la URL (/documentos/analisis). Minúsculas, sin espacios ni acentos.
// - nombre: es el nombre de la carpeta en Drive y el texto que ve el usuario.
// - modulo (opcional): módulo de permisos al que pertenece; sin él, "documentos" (Documentación).
// - procedimiento (opcional): true si los documentos llevan los datos de un procedimiento.
// - etiquetaTipo (opcional): cómo se le dice a un tipo en esa categoría ("tipo de análisis").
// - soloAdmin (opcional): true si solo el admin puede subir archivos y agregar tipos.
// - soloPublicaciones (opcional): true si no se suben archivos (solo se publican desde otra carpeta).
// - tiposFijos (opcional): true si no se agregan tipos desde la app (se crea la carpeta en Drive).
//
// Además, los usuarios pueden agregar tipos desde la pantalla (servicios/tipos.js): cada uno es
// una carpeta más dentro de la categoría en Drive. Los de acá son los fijos.
//
// Si cambiás el "nombre" de algo que ya tiene archivos, se crea una carpeta nueva:
// renombrá también la carpeta vieja en Drive para no perder los documentos.

export const CATEGORIAS = [
  {
    id: 'analisis',
    nombre: 'Análisis',
    descripcion: 'Resultados de laboratorio',
    tipos: [
      { id: 'agua-microbiologico', nombre: 'Agua - Microbiológico' },
      { id: 'agua-fisicoquimico', nombre: 'Agua - Fisicoquímico' },
      { id: 'alergenos', nombre: 'Alérgenos' },
      { id: 'aflatoxinas', nombre: 'Aflatoxinas' },
    ],
  },
  // Procedimientos generales: tiene su propia tarjeta en Inicio (módulo "procedimientos"),
  // por eso no aparece en Documentación. Sus "tipos" son las áreas de uso del documento
  // (se pueden agregar más desde la pantalla, igual que los tipos de análisis).
  {
    id: 'procedimientos',
    nombre: 'Procedimientos generales',
    descripcion: 'Procedimientos de la empresa con código, revisión y copias impresas',
    modulo: 'procedimientos', // config/permisos.js
    procedimiento: true, // pide los datos extra: código, realizó, revisión, estado, copias…
    etiquetaTipo: 'área de uso', // cómo se llama un "tipo" en esta categoría
    tipos: [
      { id: 'seguridad-alimentaria', nombre: 'Seguridad alimentaria' },
      { id: 'calidad', nombre: 'Calidad' },
      { id: 'logistica', nombre: 'Logística' },
    ],
  },
  // Clientes: su propia tarjeta en Inicio (módulo "clientes", que ningún rol tiene por defecto:
  // el admin se lo habilita a quien trata con clientes del exterior). Acá el admin "publica"
  // documentos de las otras categorías (accesos directos de Drive, ver servicios/documentos.js)
  // y el resto solo los ve y los descarga. Los "tipos" son los tipos de documentación
  // (Análisis, Procedimientos). Desde la app no se agregan tipos: para sumar otro (Certificados…)
  // se crea la carpeta en Drive, dentro de Documentos generales / Clientes, y aparece sola.
  {
    id: 'clientes',
    nombre: 'Clientes',
    descripcion: 'Documentación para enviar a los clientes del exterior',
    modulo: 'clientes',
    tiposFijos: true, // sin "Agregar tipo" en la app (ni el admin)
    soloPublicaciones: true, // nadie sube archivos acá: solo llegan publicados desde su carpeta
    etiquetaTipo: 'tipo de documentación',
    tipos: [
      { id: 'analisis', nombre: 'Análisis' },
      { id: 'procedimientos', nombre: 'Procedimientos' },
    ],
  },
  // Proveedores: desactivada por ahora. Para volver a mostrarla, sacá las // de estas líneas.
  // {
  //   id: 'proveedores',
  //   nombre: 'Proveedores',
  //   descripcion: 'Evaluaciones y certificados de proveedores',
  //   tipos: [
  //     { id: 'evaluaciones', nombre: 'Evaluaciones' },
  //     { id: 'certificados', nombre: 'Certificados' },
  //   ],
  // },
];
