// Pruebas de la API sin conectarse a Google: Drive, Firebase y Firestore son simulados.
// Correr con: npm test
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import request from 'supertest';
import { crearApp } from '../src/app.js';

const ROOT = 'root-documentos-generales';
const CARPETA = 'application/vnd.google-apps.folder';
const PDF_VALIDO = Buffer.from('%PDF-1.4\n%prueba\n');
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]); // así empiezan .docx y .xlsx
const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00]); // .doc y .xls
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Drive en memoria: guarda archivos y cuenta cuántas carpetas se crearon. */
function crearDriveFalso() {
  let siguiente = 1;
  const archivos = new Map([[ROOT, { id: ROOT, name: 'Documentos generales', mimeType: CARPETA, parents: ['unidad'] }]]);
  const nuevoId = () => `archivo-${String(siguiente++).padStart(6, '0')}`;
  const espera = () => new Promise((r) => setTimeout(r, 5));
  const error404 = () => Object.assign(new Error('not found'), { code: 404 });

  const drive = {
    archivos,
    carpetasCreadas: 0,
    files: {
      async list({ q }) {
        await espera();
        const padres = [...q.matchAll(/'([^']+)' in parents/g)].map((m) => m[1]);
        const nombre = q.match(/name = '((?:[^'\\]|\\.)*)'/)?.[1]?.replace(/\\(.)/g, '$1');
        const tipos = [...q.matchAll(/mimeType = '([^']+)'/g)].map((m) => m[1]);
        // properties has { key='origen' and value='…' } (para buscar los accesos directos)
        const prop = q.match(/properties has \{ key='([^']+)' and value='([^']+)' \}/);
        const files = [...archivos.values()].filter(
          (f) =>
            (!padres.length || padres.includes(f.parents[0])) &&
            (!prop || f.properties?.[prop[1]] === prop[2]) &&
            tipos.includes(f.mimeType) &&
            !f.trashed &&
            (!nombre || f.name === nombre),
        );
        return { data: { files } };
      },
      async create({ requestBody, media }) {
        await espera();
        if (!archivos.has(requestBody.parents[0])) throw error404();
        if (requestBody.mimeType === CARPETA) drive.carpetasCreadas++;
        const f = {
          id: nuevoId(),
          ...requestBody,
          size: media ? '17' : undefined,
          createdTime: new Date().toISOString(),
        };
        archivos.set(f.id, f);
        return { data: f };
      },
      async get({ fileId, alt }) {
        const f = archivos.get(fileId);
        if (!f) throw error404();
        if (alt === 'media') {
          const { Readable } = await import('node:stream');
          return { data: Readable.from(PDF_VALIDO) };
        }
        return { data: f };
      },
      async update({ fileId, requestBody, addParents, removeParents }) {
        const f = archivos.get(fileId);
        if (!f) throw error404();
        if (addParents) f.parents = [...f.parents.filter((p) => p !== removeParents), addParents];
        const { properties, ...resto } = requestBody;
        Object.assign(f, resto);
        if (properties) {
          // Como Drive: se mezclan con las que había y las que vienen en null se borran
          f.properties = { ...f.properties, ...properties };
          for (const [k, v] of Object.entries(f.properties)) if (v === null) delete f.properties[k];
        }
        return { data: f };
      },
    },
  };
  return drive;
}

const PERFILES = {
  'token-admin': { uid: 'u1', email: 'admin@olega.com.ar', perfil: { rol: 'admin' } },
  'token-operador': { uid: 'u2', email: 'op@olega.com.ar', perfil: { rol: 'operador' } },
  'token-sin-modulo': { uid: 'u3', email: 'x@olega.com.ar', perfil: { rol: 'operador', pantallas: [] } },
  'token-sin-rol': { uid: 'u4', email: 'y@olega.com.ar', perfil: null },
  'token-solo-docs': { uid: 'u5', email: 'd@olega.com.ar', perfil: { rol: 'operador', pantallas: ['documentos'] } },
  'token-solo-proc': { uid: 'u6', email: 'p@olega.com.ar', perfil: { rol: 'operador', pantallas: ['procedimientos'] } },
  'token-clientes': { uid: 'u7', email: 'c@olega.com.ar', perfil: { rol: 'operador', pantallas: ['clientes'] } },
  'token-encargado': { uid: 'u8', email: 'e@olega.com.ar', perfil: { rol: 'encargado' } },
};

function armar() {
  const drive = crearDriveFalso();
  const app = crearApp({
    drive,
    rootFolderId: ROOT,
    origenes: ['http://localhost:4200'],
    verificarToken: async (t) => {
      if (!PERFILES[t]) throw new Error('token inválido');
      return { uid: PERFILES[t].uid, email: PERFILES[t].email };
    },
    leerPerfil: async (uid) => Object.values(PERFILES).find((p) => p.uid === uid).perfil,
  });
  return { app, drive };
}

const como = (token) => ({ Authorization: `Bearer ${token}` });

const DATOS = {
  area: 'Calidad',
  fechaRealizacion: '2026-03-10',
  fechaVencimiento: '2027-03-10',
  responsable: 'maria@olega.com.ar',
  diasAviso: '30,7,0',
  avisar: 'jefe@olega.com.ar, calidad@olega.com.ar',
};

function subir(
  app,
  token,
  { categoria = 'analisis', tipo = 'aflatoxinas', contenido = PDF_VALIDO, nombre = 'Análisis lote 12.pdf', mime = 'application/pdf', datos = DATOS } = {},
) {
  const pedido = request(app).post('/api/documentos').set(como(token)).field('categoria', categoria).field('tipo', tipo);
  for (const [clave, valor] of Object.entries(datos)) pedido.field(clave, valor);
  return pedido.attach('archivo', contenido, { filename: nombre, contentType: mime });
}

describe('API gestor de documentación', () => {
  let app;
  let drive;
  beforeEach(() => ({ app, drive } = armar()));

  it('/api/salud responde sin login', async () => {
    await request(app).get('/api/salud').expect(200, { ok: true });
  });

  it('sin token responde 401', async () => {
    await request(app).get('/api/categorias').expect(401);
  });

  it('usuario sin rol o sin el módulo responde 403', async () => {
    await request(app).get('/api/categorias').set(como('token-sin-rol')).expect(403);
    await request(app).get('/api/categorias').set(como('token-sin-modulo')).expect(403);
  });

  it('devuelve las categorías y si el usuario puede eliminar', async () => {
    const op = await request(app).get('/api/categorias').set(como('token-operador')).expect(200);
    assert.equal(op.body.categorias[0].id, 'analisis');
    assert.equal(op.body.puedeEliminar, false);
    const admin = await request(app).get('/api/categorias').set(como('token-admin')).expect(200);
    assert.equal(admin.body.puedeEliminar, true);
  });

  it('lista vacía si todavía no hay carpeta (y no la crea)', async () => {
    const res = await request(app)
      .get('/api/documentos?categoria=analisis&tipo=agua-microbiologico')
      .set(como('token-operador'))
      .expect(200);
    assert.deepEqual(res.body, []);
    assert.equal(drive.carpetasCreadas, 0);
  });

  it('sube un PDF a Documentos generales/Análisis/Aflatoxinas con el nombre con acentos', async () => {
    const res = await subir(app, 'token-operador').expect(201);
    assert.equal(res.body.nombre, 'Análisis lote 12.pdf');
    assert.equal(res.body.subidoPor, 'op@olega.com.ar');

    const archivo = drive.archivos.get(res.body.id);
    const anio = drive.archivos.get(archivo.parents[0]);
    const tipo = drive.archivos.get(anio.parents[0]);
    const categoria = drive.archivos.get(tipo.parents[0]);
    assert.equal(anio.name, '2026'); // año de la fecha de realización
    assert.equal(tipo.name, 'Aflatoxinas');
    assert.equal(categoria.name, 'Análisis');
    assert.equal(categoria.parents[0], ROOT);

    const lista = await request(app)
      .get('/api/documentos?categoria=analisis&tipo=aflatoxinas')
      .set(como('token-operador'))
      .expect(200);
    assert.equal(lista.body.length, 1);
  });

  it('guarda área, fechas y responsable junto al PDF y los devuelve en la lista', async () => {
    const { body: doc } = await subir(app, 'token-operador', {
      datos: { ...DATOS, nombre: '  Agua pozo 2   marzo ' },
    }).expect(201);
    assert.equal(doc.nombre, 'Agua pozo 2 marzo.pdf');
    assert.equal(doc.area, 'Calidad');
    assert.equal(doc.fechaRealizacion, '2026-03-10');
    assert.equal(doc.fechaVencimiento, '2027-03-10');
    assert.equal(doc.responsable, 'maria@olega.com.ar');
    assert.deepEqual(doc.diasAviso, [30, 7, 0]);
    assert.deepEqual(doc.avisar, ['jefe@olega.com.ar', 'calidad@olega.com.ar']);
    // Públicas (properties) para que el script de avisos las pueda leer
    const props = drive.archivos.get(doc.id).properties;
    assert.equal(props.avisar2, 'calidad@olega.com.ar');
    assert.equal(props.avisar3, undefined);

    const { body: lista } = await request(app)
      .get('/api/documentos?categoria=analisis&tipo=aflatoxinas')
      .set(como('token-operador'))
      .expect(200);
    assert.equal(lista[0].responsable, 'maria@olega.com.ar');
  });

  it('el vencimiento es opcional (y sin vencimiento no hay avisos)', async () => {
    const { fechaVencimiento, ...sinVencimiento } = DATOS;
    const { body: doc } = await subir(app, 'token-operador', { datos: sinVencimiento }).expect(201);
    assert.equal(doc.fechaVencimiento, null);
    assert.deepEqual(doc.diasAviso, []);
    assert.deepEqual(doc.avisar, []);
    assert.equal(drive.archivos.get(doc.id).properties.fechaVencimiento, undefined);
  });

  it('ordena los días de aviso y no repite al responsable en "avisar"', async () => {
    const { body: doc } = await subir(app, 'token-operador', {
      datos: { ...DATOS, diasAviso: '0, 15,15', avisar: 'MARIA@olega.com.ar,otro@olega.com.ar' },
    }).expect(201);
    assert.deepEqual(doc.diasAviso, [15, 0]);
    assert.deepEqual(doc.avisar, ['otro@olega.com.ar']);
  });

  it('rechaza datos faltantes o fechas inválidas', async () => {
    const casos = [
      [{ ...DATOS, area: '   ' }, /área/],
      [{ ...DATOS, responsable: '' }, /responsable/],
      [{ ...DATOS, fechaRealizacion: '2026-02-30' }, /realización/],
      [{ ...DATOS, fechaVencimiento: '10/03/2027' }, /vencimiento/],
      [{ ...DATOS, fechaVencimiento: '2026-01-01' }, /anterior/],
      [{ ...DATOS, area: 'x'.repeat(61) }, /60 caracteres/],
      [{ ...DATOS, responsable: 'María Pérez' }, /mail válido/],
      [{ ...DATOS, avisar: 'jefe@olega.com.ar, cualquiera' }, /cualquiera/],
      [{ ...DATOS, diasAviso: '30,-1' }, /entre 0 y 365/],
      [{ ...DATOS, diasAviso: '1,2,3,4,5,6,7' }, /hasta 6 avisos/],
    ];
    for (const [datos, mensaje] of casos) {
      const res = await subir(app, 'token-operador', { datos }).expect(400);
      assert.match(res.body.mensaje, mensaje);
    }
    assert.equal(drive.carpetasCreadas, 0); // no llega a tocar Drive
  });

  it('Análisis tiene Agua (microbiológico y fisicoquímico), Alérgenos y Aflatoxinas', async () => {
    const { body } = await request(app).get('/api/categorias').set(como('token-operador')).expect(200);
    const tipos = body.categorias.find((c) => c.id === 'analisis').tipos.map((t) => t.id);
    assert.deepEqual(tipos, ['agua-microbiologico', 'agua-fisicoquimico', 'alergenos', 'aflatoxinas']);
  });

  it('edita los datos: quien lo subió sí, otro operador no', async () => {
    const { body: doc } = await subir(app, 'token-admin').expect(201);
    const cambios = { ...DATOS, nombre: 'Nuevo nombre', area: 'Producción', diasAviso: [60], avisar: [] };

    await request(app).patch(`/api/documentos/${doc.id}`).set(como('token-operador')).send(cambios).expect(403);
    const { body: editado } = await request(app)
      .patch(`/api/documentos/${doc.id}`)
      .set(como('token-admin'))
      .send(cambios)
      .expect(200);
    assert.equal(editado.nombre, 'Nuevo nombre.pdf');
    assert.equal(editado.area, 'Producción');
    assert.deepEqual(editado.diasAviso, [60]);
    assert.deepEqual(editado.avisar, []); // los mails anteriores se borraron
    assert.equal(editado.subidoPor, 'admin@olega.com.ar'); // no se pierde

    // El responsable también puede editarlo
    const { body: propio } = await subir(app, 'token-admin', { datos: { ...DATOS, responsable: 'op@olega.com.ar' } }).expect(201);
    await request(app).patch(`/api/documentos/${propio.id}`).set(como('token-operador')).send(cambios).expect(200);
  });

  it('separa por año y lista todos los años juntos (y los PDF viejos sueltos en el tipo)', async () => {
    const { body: d2025 } = await subir(app, 'token-operador', { datos: { ...DATOS, fechaRealizacion: '2025-06-01' } }).expect(201);
    const { body: d2026 } = await subir(app, 'token-operador').expect(201);
    const carpeta2025 = drive.archivos.get(drive.archivos.get(d2025.id).parents[0]);
    const carpeta2026 = drive.archivos.get(drive.archivos.get(d2026.id).parents[0]);
    assert.equal(carpeta2025.name, '2025');
    assert.equal(carpeta2026.name, '2026');

    // Un PDF de antes de separar por año, directo en la carpeta del tipo
    const viejo = { id: 'pdf-viejo-0000000', name: 'viejo.pdf', mimeType: 'application/pdf', parents: [carpeta2025.parents[0]], properties: {} };
    drive.archivos.set(viejo.id, viejo);

    const { body: lista } = await request(app)
      .get('/api/documentos?categoria=analisis&tipo=aflatoxinas')
      .set(como('token-operador'))
      .expect(200);
    assert.deepEqual(lista.map((d) => d.id).sort(), [d2025.id, d2026.id, viejo.id].sort());
    await request(app).get(`/api/documentos/${viejo.id}/archivo`).set(como('token-operador')).expect(200);
  });

  it('al cambiar el año de realización, mueve el PDF a la carpeta de ese año', async () => {
    const { body: doc } = await subir(app, 'token-admin').expect(201);
    await request(app)
      .patch(`/api/documentos/${doc.id}`)
      .set(como('token-admin'))
      .send({ ...DATOS, fechaRealizacion: '2024-12-31' })
      .expect(200);
    const archivo = drive.archivos.get(doc.id);
    assert.equal(archivo.parents.length, 1);
    assert.equal(drive.archivos.get(archivo.parents[0]).name, '2024');
  });

  it('agrega un tipo de análisis nuevo: aparece en las categorías y se le pueden subir PDFs', async () => {
    const r = await request(app)
      .post('/api/categorias/analisis/tipos')
      .set(como('token-operador'))
      .send({ nombre: '  Metales   pesados ' })
      .expect(201);
    assert.deepEqual(r.body, { id: 'metales-pesados', nombre: 'Metales pesados', agregado: true });

    const cats = await request(app).get('/api/categorias').set(como('token-operador')).expect(200);
    const ids = cats.body.categorias[0].tipos.map((t) => t.id);
    assert.deepEqual(ids, ['agua-microbiologico', 'agua-fisicoquimico', 'alergenos', 'aflatoxinas', 'metales-pesados']);

    await subir(app, 'token-operador', { tipo: 'metales-pesados' }).expect(201);
    const lista = await request(app)
      .get('/api/documentos?categoria=analisis&tipo=metales-pesados')
      .set(como('token-operador'))
      .expect(200);
    assert.equal(lista.body.length, 1);
    const carpetaTipo = [...drive.archivos.values()].find((f) => f.name === 'Metales pesados');
    assert.ok(carpetaTipo, 'se creó la carpeta del tipo en Drive');
  });

  it('no deja repetir el nombre de un tipo (sin importar mayúsculas, acentos ni signos)', async () => {
    const agregar = (nombre) =>
      request(app).post('/api/categorias/analisis/tipos').set(como('token-operador')).send({ nombre });
    const fijo = await agregar('ALERGENOS').expect(409);
    assert.match(fijo.body.mensaje, /Ya existe un tipo de análisis llamado "Alérgenos"/);
    await agregar('agua microbiologico').expect(409);
    await agregar('Metales pesados').expect(201);
    await agregar('metales-PESADOS').expect(409);
  });

  it('rechaza nombres de tipo vacíos, muy largos o con signos raros', async () => {
    const agregar = (nombre) =>
      request(app).post('/api/categorias/analisis/tipos').set(como('token-operador')).send({ nombre });
    await agregar('   ').expect(400);
    await agregar('x'.repeat(61)).expect(400);
    await agregar('Agua/Pozo').expect(400);
    await agregar('---').expect(400);
    await request(app).post('/api/categorias/inventada/tipos').set(como('token-operador')).send({ nombre: 'Algo' }).expect(404);
  });

  it('5 subidas a la vez crean cada carpeta una sola vez', async () => {
    await Promise.all(Array.from({ length: 5 }, () => subir(app, 'token-operador').expect(201)));
    assert.equal(drive.carpetasCreadas, 3); // Análisis + Aflatoxinas + 2026
  });

  it('rechaza archivos que no son PDF, Word ni Excel, o que no son lo que dicen ser', async () => {
    const png = await subir(app, 'token-operador', { mime: 'image/png', nombre: 'foto.png' }).expect(400);
    assert.match(png.body.mensaje, /PDF, Word .* o Excel/);
    const falso = await subir(app, 'token-operador', { contenido: Buffer.from('no soy un pdf') }).expect(400);
    assert.match(falso.body.mensaje, /no es un \.pdf válido/);
    // Un PDF con nombre de Excel, o un .doc viejo disfrazado de .docx
    await subir(app, 'token-operador', { nombre: 'planilla.xlsx', mime: XLSX }).expect(400);
    await subir(app, 'token-operador', { nombre: 'informe.docx', mime: DOCX, contenido: OLE }).expect(400);
  });

  it('sube Word y Excel (nuevos y viejos) sin convertirlos y los lista con su formato', async () => {
    const casos = [
      ['Informe.docx', ZIP, DOCX, 'docx'],
      ['Informe viejo.DOC', OLE, 'application/msword', 'doc'],
      ['Resultados.xlsx', ZIP, XLSX, 'xlsx'],
      ['Resultados viejos.xls', OLE, 'application/vnd.ms-excel', 'xls'],
    ];
    for (const [nombre, contenido, mime, formato] of casos) {
      // Safari a veces manda "application/octet-stream": vale la extensión + la firma
      const { body } = await subir(app, 'token-operador', {
        nombre,
        contenido,
        mime: 'application/octet-stream',
        datos: { ...DATOS, nombre: '' },
      }).expect(201);
      assert.equal(body.formato, formato);
      assert.equal(body.nombre, nombre.replace(/\.[^.]+$/, `.${formato}`));
      assert.equal(drive.archivos.get(body.id).mimeType, mime);
    }
    await subir(app, 'token-operador').expect(201);
    const lista = await request(app)
      .get('/api/documentos?categoria=analisis&tipo=aflatoxinas')
      .set(como('token-operador'))
      .expect(200);
    assert.deepEqual(lista.body.map((d) => d.formato).sort(), ['doc', 'docx', 'pdf', 'xls', 'xlsx']);
  });

  it('al editar un Excel, el nombre sigue terminando en .xlsx', async () => {
    const { body: doc } = await subir(app, 'token-operador', { nombre: 'a.xlsx', contenido: ZIP, mime: XLSX }).expect(201);
    const { body } = await request(app)
      .patch(`/api/documentos/${doc.id}`)
      .set(como('token-operador'))
      .send({ ...DATOS, nombre: 'Planilla de control' })
      .expect(200);
    assert.equal(body.nombre, 'Planilla de control.xlsx');
  });

  it('rechaza archivos de más de 20 MB', async () => {
    const grande = Buffer.concat([PDF_VALIDO, Buffer.alloc(20 * 1024 * 1024)]);
    const res = await subir(app, 'token-operador', { contenido: grande }).expect(413);
    assert.match(res.body.mensaje, /20 MB/);
  });

  it('rechaza categorías o tipos inventados', async () => {
    await subir(app, 'token-operador', { categoria: 'hackeo' }).expect(400);
    await subir(app, 'token-operador', { tipo: 'inventado' }).expect(400);
  });

  it('el operador no puede eliminar; el admin manda a la papelera', async () => {
    const { body: doc } = await subir(app, 'token-operador').expect(201);
    await request(app).delete(`/api/documentos/${doc.id}`).set(como('token-operador')).expect(403);
    await request(app).delete(`/api/documentos/${doc.id}`).set(como('token-admin')).expect(204);
    assert.equal(drive.archivos.get(doc.id).trashed, true);
    await request(app).delete(`/api/documentos/${doc.id}`).set(como('token-admin')).expect(404);
  });

  it('no deja abrir ni borrar archivos fuera de Documentos generales', async () => {
    const otra = { id: 'carpeta-ajena-000', name: 'RRHH', mimeType: CARPETA, parents: ['otra-carpeta-raiz'] };
    const sub = { id: 'subcarpeta-ajena-0', name: 'Sueldos', mimeType: CARPETA, parents: [otra.id] };
    const pdf = { id: 'pdf-ajeno-0000000', name: 'sueldos.pdf', mimeType: 'application/pdf', parents: [sub.id] };
    for (const f of [otra, sub, pdf]) drive.archivos.set(f.id, f);

    await request(app).get(`/api/documentos/${pdf.id}/archivo`).set(como('token-admin')).expect(403);
    await request(app).delete(`/api/documentos/${pdf.id}`).set(como('token-admin')).expect(403);
  });

  it('abre el PDF para verlo en el navegador', async () => {
    const { body: doc } = await subir(app, 'token-operador').expect(201);
    const res = await request(app).get(`/api/documentos/${doc.id}/archivo`).set(como('token-operador')).expect(200);
    assert.equal(res.headers['content-type'], 'application/pdf');
    assert.match(res.headers['content-disposition'], /inline/);
  });

  it('descarga el archivo (Word o Excel) con su tipo y su nombre', async () => {
    const { body: doc } = await subir(app, 'token-operador', {
      nombre: 'Control de agua.xlsx',
      contenido: ZIP,
      mime: XLSX,
      datos: { ...DATOS, nombre: '' },
    }).expect(201);
    const res = await request(app)
      .get(`/api/documentos/${doc.id}/archivo?descargar=1`)
      .set(como('token-operador'))
      .expect(200);
    assert.equal(res.headers['content-type'], XLSX);
    assert.equal(res.headers['content-disposition'], "attachment; filename*=UTF-8''Control%20de%20agua.xlsx");
  });

  it('si borran una carpeta a mano en Drive, la vuelve a crear', async () => {
    const { body: doc } = await subir(app, 'token-operador').expect(201);
    const tipoId = drive.archivos.get(doc.id).parents[0];
    drive.archivos.delete(tipoId); // alguien la borró en Drive
    await subir(app, 'token-operador').expect(201);
  });

  // ── Procedimientos generales ──────────────────────────────────────────

  const PROCEDIMIENTO = {
    nombre: 'Lavado de manos',
    fechaRealizacion: '2026-05-04',
    fechaVencimiento: '2027-05-04',
    responsable: 'maria@olega.com.ar',
    diasAviso: '30,0',
    avisar: '',
    codigo: 'PG-SA-001',
    realizo: 'Juan Pérez',
    revision: '3',
    estadoUso: 'en-uso',
    copias: '2',
    areasImpresion: 'Planta, Depósito',
  };
  const subirProcedimiento = (token, datos = PROCEDIMIENTO, tipo = 'seguridad-alimentaria') =>
    subir(app, token, { categoria: 'procedimientos', tipo, nombre: 'Lavado de manos.pdf', datos });

  it('sube un procedimiento con código, revisión, estado y copias (el área es el área de uso)', async () => {
    const { body: doc } = await subirProcedimiento('token-operador').expect(201);
    assert.equal(doc.codigo, 'PG-SA-001');
    assert.equal(doc.realizo, 'Juan Pérez');
    assert.equal(doc.revision, 3);
    assert.equal(doc.estadoUso, 'en-uso');
    assert.equal(doc.copias, 2);
    assert.deepEqual(doc.areasImpresion, ['Planta', 'Depósito']);
    assert.equal(doc.area, 'Seguridad alimentaria');
    assert.deepEqual(doc.diasAviso, [30, 0]);

    const archivo = drive.archivos.get(doc.id);
    assert.equal(archivo.properties.estadoUso, 'en-uso'); // públicas: las lee el script de avisos
    const tipo = drive.archivos.get(drive.archivos.get(archivo.parents[0]).parents[0]);
    assert.equal(tipo.name, 'Seguridad alimentaria');
    assert.equal(drive.archivos.get(tipo.parents[0]).name, 'Procedimientos generales');
  });

  it('valida los datos del procedimiento', async () => {
    const con = (cambios) => subirProcedimiento('token-operador', { ...PROCEDIMIENTO, ...cambios });
    await con({ codigo: '' }).expect(400);
    const sinNombre = await con({ nombre: '  ' }).expect(400);
    assert.match(sinNombre.body.mensaje, /nombre del documento/);
    await con({ realizo: ' ' }).expect(400);
    await con({ revision: 'A' }).expect(400);
    await con({ revision: '' }).expect(400);
    await con({ estadoUso: 'vigente' }).expect(400);
    await con({ copias: '-1' }).expect(400);
    const sinArea = await con({ copias: '1', areasImpresion: '' }).expect(400);
    assert.match(sinArea.body.mensaje, /en qué área/);
    // Sin copias impresas no se guardan áreas de impresión
    const { body } = await con({ copias: '0', areasImpresion: 'Planta' }).expect(201);
    assert.deepEqual(body.areasImpresion, []);
    assert.equal(body.copias, 0);
  });

  it('edita un procedimiento: pasa a Obsoleto y conserva el área de uso', async () => {
    const { body: doc } = await subirProcedimiento('token-operador').expect(201);
    const { body } = await request(app)
      .patch(`/api/documentos/${doc.id}`)
      .set(como('token-operador'))
      .send({ ...PROCEDIMIENTO, area: 'Otra', revision: 4, estadoUso: 'obsoleto', copias: 0, avisar: [], diasAviso: [30] })
      .expect(200);
    assert.equal(body.estadoUso, 'obsoleto');
    assert.equal(body.revision, 4);
    assert.equal(body.area, 'Seguridad alimentaria');
    assert.equal(drive.archivos.get(doc.id).properties.areasImpresion, undefined);
  });

  it('se pueden agregar áreas de uso nuevas', async () => {
    const r = await request(app)
      .post('/api/categorias/procedimientos/tipos')
      .set(como('token-operador'))
      .send({ nombre: 'Mantenimiento' })
      .expect(201);
    assert.equal(r.body.id, 'mantenimiento');
    const repetida = await request(app)
      .post('/api/categorias/procedimientos/tipos')
      .set(como('token-operador'))
      .send({ nombre: 'logistica' })
      .expect(409);
    assert.match(repetida.body.mensaje, /Ya existe el área de uso "Logística"/);
    await subirProcedimiento('token-operador', PROCEDIMIENTO, 'mantenimiento').expect(201);
  });

  it('cada módulo ve solo sus categorías y documentos', async () => {
    const docs = await request(app).get('/api/categorias').set(como('token-solo-docs')).expect(200);
    assert.deepEqual(docs.body.categorias.map((c) => c.id), ['analisis']);
    const proc = await request(app).get('/api/categorias').set(como('token-solo-proc')).expect(200);
    assert.deepEqual(proc.body.categorias.map((c) => c.id), ['procedimientos']);

    const { body: p } = await subirProcedimiento('token-solo-proc').expect(201);
    await subirProcedimiento('token-solo-docs').expect(403);
    await subir(app, 'token-solo-proc').expect(403);
    await request(app).get('/api/documentos?categoria=procedimientos&tipo=calidad').set(como('token-solo-docs')).expect(403);
    await request(app).get(`/api/documentos/${p.id}/archivo`).set(como('token-solo-docs')).expect(403);
    await request(app).get(`/api/documentos/${p.id}/archivo`).set(como('token-solo-proc')).expect(200);
    await request(app)
      .post('/api/categorias/procedimientos/tipos')
      .set(como('token-solo-docs'))
      .send({ nombre: 'Otra' })
      .expect(403);
  });

  // ── Clientes y publicaciones ──────────────────────────────────────────

  const ATAJO = 'application/vnd.google-apps.shortcut';
  const publicar = (token, id, destinos) =>
    request(app).put(`/api/documentos/${id}/publicaciones`).set(como(token)).send({ destinos });
  const listarClientes = (token, tipo = 'analisis') =>
    request(app).get(`/api/documentos?categoria=clientes&tipo=${tipo}`).set(como(token));

  it('Clientes no lo ve ningún rol por defecto: solo el admin y a quien se lo habilitan', async () => {
    const ids = async (token) =>
      (await request(app).get('/api/categorias').set(como(token)).expect(200)).body.categorias.map((c) => c.id);
    assert.ok(!(await ids('token-operador')).includes('clientes'));
    assert.ok(!(await ids('token-encargado')).includes('clientes'));
    assert.ok((await ids('token-admin')).includes('clientes'));
    assert.deepEqual(await ids('token-clientes'), ['clientes']);
    await listarClientes('token-operador').expect(403);
    const { body } = await request(app).get('/api/categorias').set(como('token-admin')).expect(200);
    assert.equal(body.puedePublicar, true);
  });

  it('el admin publica un análisis en Clientes: el personal de Clientes lo ve y lo descarga', async () => {
    const { body: doc } = await subir(app, 'token-operador').expect(201);
    const { body: r } = await publicar('token-admin', doc.id, ['clientes/analisis']).expect(200);
    assert.deepEqual(r.destinos, ['clientes/analisis']);

    // En Drive: un acceso directo (no una copia) dentro de Clientes / Análisis / 2026
    const atajos = [...drive.archivos.values()].filter((f) => f.mimeType === ATAJO);
    assert.equal(atajos.length, 1);
    assert.equal(atajos[0].shortcutDetails.targetId, doc.id);
    const anio = drive.archivos.get(atajos[0].parents[0]);
    assert.equal(drive.archivos.get(drive.archivos.get(anio.parents[0]).parents[0]).name, 'Clientes');

    const { body: lista } = await listarClientes('token-clientes').expect(200);
    assert.equal(lista.length, 1);
    assert.equal(lista[0].id, atajos[0].id);
    assert.equal(lista[0].nombre, 'Análisis lote 12.pdf');
    assert.equal(lista[0].fechaVencimiento, '2027-03-10'); // los datos del original
    assert.deepEqual(lista[0].publicado, { idOriginal: doc.id, desde: 'Análisis › Aflatoxinas' });

    const descarga = await request(app).get(`/api/documentos/${lista[0].id}/archivo?descargar=1`).set(como('token-clientes')).expect(200);
    assert.equal(descarga.headers['content-type'], 'application/pdf');
    assert.match(descarga.headers['content-disposition'], /An%C3%A1lisis%20lote%2012\.pdf/);
    // …pero el original (en Análisis) no
    await request(app).get(`/api/documentos/${doc.id}/archivo`).set(como('token-clientes')).expect(403);

    // Sigue apareciendo una sola vez en Análisis (el acceso directo no está ahí)
    const { body: enAnalisis } = await request(app).get('/api/documentos?categoria=analisis&tipo=aflatoxinas').set(como('token-operador'));
    assert.equal(enAnalisis.length, 1);
  });

  it('solo el admin publica; en Clientes no se sube nada ni se agregan tipos desde la app', async () => {
    // Una subcarpeta creada a mano en Drive: Documentos generales / Clientes / Certificados
    const clientes = await drive.files.create({ requestBody: { name: 'Clientes', mimeType: CARPETA, parents: [ROOT] } });
    await drive.files.create({ requestBody: { name: 'Certificados', mimeType: CARPETA, parents: [clientes.data.id] } });
    const { body: doc } = await subir(app, 'token-operador').expect(201);
    await publicar('token-operador', doc.id, ['clientes/analisis']).expect(403);
    await publicar('token-encargado', doc.id, ['clientes/analisis']).expect(403);
    await request(app).get(`/api/documentos/${doc.id}/publicaciones`).set(como('token-encargado')).expect(403);
    await subir(app, 'token-clientes', { categoria: 'clientes', tipo: 'analisis' }).expect(403);
    // En Clientes no se agregan tipos desde la app (ni el admin)…
    await request(app).post('/api/categorias/clientes/tipos').set(como('token-clientes')).send({ nombre: 'Certificados' }).expect(403);
    const sinAgregar = await request(app).post('/api/categorias/clientes/tipos').set(como('token-admin')).send({ nombre: 'Certificados' }).expect(403);
    assert.match(sinAgregar.body.mensaje, /creá la carpeta en Drive/);

    // …para sumar uno se crea la carpeta en Drive (arriba: Clientes / Certificados) y aparece sola
    // En Clientes nadie sube archivos (ni el admin): solo llegan publicados
    const directo = await subir(app, 'token-admin', { categoria: 'clientes', tipo: 'certificados' }).expect(403);
    assert.match(directo.body.mensaje, /Clientes…/);
    const { body } = await request(app).get('/api/categorias').set(como('token-clientes')).expect(200);
    assert.deepEqual(body.categorias[0].tipos.map((t) => t.id), ['analisis', 'procedimientos', 'certificados']);
  });

  it('publicar deja exactamente las subcarpetas de Clientes pedidas (y solo en Clientes)', async () => {
    const { body: doc } = await subir(app, 'token-operador').expect(201);
    // En las carpetas internas no se publica
    const interna = await publicar('token-admin', doc.id, ['clientes/analisis', 'procedimientos/calidad']).expect(400);
    assert.match(interna.body.mensaje, /Solo se puede publicar en Clientes/);
    await publicar('token-admin', doc.id, ['analisis/alergenos']).expect(400);
    assert.equal([...drive.archivos.values()].filter((f) => f.mimeType === ATAJO).length, 0);

    await publicar('token-admin', doc.id, ['clientes/analisis', 'clientes/procedimientos']).expect(200);
    let actual = await request(app).get(`/api/documentos/${doc.id}/publicaciones`).set(como('token-admin')).expect(200);
    assert.deepEqual(actual.body.destinos.sort(), ['clientes/analisis', 'clientes/procedimientos']);

    await publicar('token-admin', doc.id, ['clientes/analisis']).expect(200);
    actual = await request(app).get(`/api/documentos/${doc.id}/publicaciones`).set(como('token-admin')).expect(200);
    assert.deepEqual(actual.body.destinos, ['clientes/analisis']);
    const vivos = () => [...drive.archivos.values()].filter((f) => f.mimeType === ATAJO && !f.trashed).length;
    assert.equal(vivos(), 1);

    // Publicar de nuevo lo mismo no crea otro acceso directo
    await publicar('token-admin', doc.id, ['clientes/analisis']).expect(200);
    assert.equal(vivos(), 1);

    await publicar('token-admin', doc.id, []).expect(200);
    assert.equal(vivos(), 0);
    await publicar('token-admin', doc.id, ['clientes/inventado']).expect(400);
    await publicar('token-admin', doc.id, 'clientes/analisis').expect(400);
  });

  it('en Clientes nadie quita (ni el admin): se saca desde el original; borrar el original lo quita', async () => {
    const { body: doc } = await subir(app, 'token-operador').expect(201);
    await publicar('token-admin', doc.id, ['clientes/analisis']).expect(200);
    const atajoId = (await listarClientes('token-admin').expect(200)).body[0].id;

    // Desde Clientes no se elimina ni se quita
    await request(app).delete(`/api/documentos/${atajoId}`).set(como('token-clientes')).expect(403);
    await request(app).delete(`/api/documentos/${atajoId}`).set(como('token-encargado')).expect(403);
    const admin = await request(app).delete(`/api/documentos/${atajoId}`).set(como('token-admin')).expect(403);
    assert.match(admin.body.mensaje, /desde la carpeta original/);
    assert.equal((await listarClientes('token-admin')).body.length, 1);

    // El admin lo saca desmarcándolo desde la carpeta original; el original queda
    await publicar('token-admin', doc.id, []).expect(200);
    assert.equal((await listarClientes('token-admin')).body.length, 0);
    assert.ok(!drive.archivos.get(doc.id).trashed);

    await publicar('token-admin', doc.id, ['clientes/analisis']).expect(200);
    await request(app).delete(`/api/documentos/${doc.id}`).set(como('token-admin')).expect(204);
    assert.equal([...drive.archivos.values()].filter((f) => f.mimeType === ATAJO && !f.trashed).length, 0);
    assert.equal((await listarClientes('token-admin')).body.length, 0);
  });

  it('una publicación no se edita (se edita el original y se ve actualizada)', async () => {
    const { body: doc } = await subir(app, 'token-admin').expect(201);
    await publicar('token-admin', doc.id, ['clientes/analisis']).expect(200);
    const atajoId = (await listarClientes('token-admin')).body[0].id;
    await request(app).patch(`/api/documentos/${atajoId}`).set(como('token-admin')).send(DATOS).expect(404);
    await request(app).patch(`/api/documentos/${doc.id}`).set(como('token-admin')).send({ ...DATOS, nombre: 'Corregido' }).expect(200);
    assert.equal((await listarClientes('token-clientes')).body[0].nombre, 'Corregido.pdf');
  });

  it('bloquea llamadas desde otros sitios web', async () => {
    await request(app).get('/api/salud').set('Origin', 'https://sitio-malo.com').expect(403);
  });
});
