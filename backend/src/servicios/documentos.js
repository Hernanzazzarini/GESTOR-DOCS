import { Readable } from 'node:stream';
import { MIMES, formatoPorMime } from '../config/formatos.js';
import { ES_ANIO, crearServicioCarpetas } from './carpetas.js';
import { ErrorHttp, esNoEncontrado } from './errores.js';
import { aPropiedades, desdePropiedades } from './datos-documento.js';

const CAMPOS_DOC = 'id, name, mimeType, size, createdTime, properties, appProperties, shortcutDetails';
// PDF, Word o Excel (config/formatos.js)
const CONSULTA_FORMATOS = `(${MIMES.map((m) => `mimeType = '${m}'`).join(' or ')})`;

// ── Publicaciones ───────────────────────────────────────────────────────────
// Un documento se sube UNA vez a su carpeta. El admin lo puede "publicar" en Clientes
// (en la subcarpeta que elija): ahí se crea un acceso directo de Drive que apunta al original.
// Así, si se corrige el original, se ve corregido en todos lados, y el script de avisos
// (que solo lee PDF/Word/Excel) no manda avisos repetidos.
// Cada acceso directo guarda en sus properties:
//   origen  = ID del archivo original      destino = "categoriaId/tipoId" donde está publicado
//   desde   = "Análisis › Aflatoxinas"     publicadoPor = mail del admin
export const ATAJO = 'application/vnd.google-apps.shortcut';
const CONSULTA_LISTA = `(${CONSULTA_FORMATOS.slice(1, -1)} or mimeType = '${ATAJO}')`;

/** Corta un texto para que entre en una property de Drive (124 bytes contando la clave). */
function recortar(texto, bytes) {
  let t = String(texto);
  while (Buffer.byteLength(t) > bytes) t = t.slice(0, -1);
  return t;
}

export function crearServicioDocumentos(drive, rootFolderId, carpetas = crearServicioCarpetas(drive)) {

  /** Reintenta una vez si Drive dice 404 (una carpeta guardada en memoria ya no existe). */
  async function conReintento(fn) {
    try {
      return await fn();
    } catch (err) {
      if (!esNoEncontrado(err)) throw err;
      carpetas.olvidar();
      return fn();
    }
  }

  // Los datos de cada documento (área, fechas, responsable, avisos) viajan con el PDF en Drive:
  // ver datos-documento.js
  function aDocumento(f) {
    return {
      id: f.id,
      nombre: f.name,
      formato: formatoPorMime(f.mimeType)?.extension ?? 'pdf', // "pdf", "docx", "xlsx"…
      tamanio: Number(f.size ?? 0),
      fecha: f.createdTime,
      ...desdePropiedades(f),
    };
  }

  const NINGUNA = { id: null, name: '', parents: [] };

  /** Carpeta padre de algo. Si no existe (o no se puede subir más), devuelve NINGUNA: queda "afuera". */
  async function carpeta(id) {
    if (!id) return NINGUNA;
    try {
      const { data } = await drive.files.get({ fileId: id, supportsAllDrives: true, fields: 'id, name, parents' });
      return data;
    } catch (err) {
      if (esNoEncontrado(err)) return NINGUNA;
      throw err;
    }
  }

  /**
   * Comprueba que el archivo es un PDF que está en Documentos generales / Categoría / Tipo / Año
   * (o directo en el Tipo, como se guardaban antes de separar por año).
   * Así nadie puede abrir o borrar otro archivo de la Unidad compartida adivinando su ID.
   * permitir(nombreCategoria) → false si el usuario no puede ver esa categoría (403).
   * Devuelve { archivo, tipoId, tipo, categoria } (tipo y categoria: nombres de las carpetas).
   */
  async function verificarUbicacion(id, permitir = () => true, { atajos = false } = {}) {
    try {
      const { data: archivo } = await drive.files.get({
        fileId: id,
        supportsAllDrives: true,
        fields: `${CAMPOS_DOC}, trashed, parents`,
      });
      const tipoValido = MIMES.includes(archivo.mimeType) || (atajos && archivo.mimeType === ATAJO);
      if (archivo.trashed || !tipoValido) throw new ErrorHttp(404, 'El documento no existe.');

      const padre = await carpeta(archivo.parents?.[0]);
      const abuelo = await carpeta(padre.parents?.[0]);
      const bisabuelo = await carpeta(abuelo.parents?.[0]);
      let ubicacion;
      // Sin año: padre = tipo, abuelo = categoría, bisabuelo = raíz
      if (bisabuelo.id === rootFolderId) {
        ubicacion = { archivo, tipoId: padre.id, tipo: padre.name, categoria: abuelo.name };
      } else if (ES_ANIO.test(padre.name) && bisabuelo.parents?.[0] === rootFolderId) {
        // Con año: padre = año, abuelo = tipo, bisabuelo = categoría
        ubicacion = { archivo, tipoId: abuelo.id, tipo: abuelo.name, categoria: bisabuelo.name };
      } else {
        throw new ErrorHttp(403, 'Ese archivo no pertenece a Documentos generales.');
      }
      if (!permitir(ubicacion.categoria)) throw new ErrorHttp(403, 'No tenés habilitado este módulo.');
      return ubicacion;
    } catch (err) {
      if (esNoEncontrado(err)) throw new ErrorHttp(404, 'El documento no existe.');
      throw err;
    }
  }

  /** Accesos directos (no en la papelera) que apuntan a un documento. */
  async function atajosDe(id) {
    const res = await drive.files.list({
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      corpora: 'allDrives',
      q: `properties has { key='origen' and value='${id}' } and mimeType = '${ATAJO}' and trashed = false`,
      fields: 'files(id, name, properties)',
      pageSize: 1000,
    });
    return res.data.files ?? [];
  }

  /**
   * Un acceso directo de la lista → el documento original con sus datos, marcado como publicado.
   * null si el original ya no existe o está en la papelera (no se muestra).
   */
  async function resolverAtajo(atajo) {
    const origenId = atajo.shortcutDetails?.targetId ?? atajo.properties?.origen;
    if (!origenId) return null;
    try {
      const { data: original } = await drive.files.get({
        fileId: origenId,
        supportsAllDrives: true,
        fields: `${CAMPOS_DOC}, trashed`,
      });
      if (original.trashed || !MIMES.includes(original.mimeType)) return null;
      return {
        ...aDocumento(original),
        id: atajo.id, // Ver, Descargar y Quitar usan el ID del acceso directo
        publicado: { idOriginal: original.id, desde: atajo.properties?.desde ?? null },
      };
    } catch (err) {
      if (esNoEncontrado(err)) return null;
      throw err;
    }
  }

  return {
    async listar(categoria, tipo) {
      return conReintento(async () => {
        const tipoId = await carpetas.carpetaExistente(rootFolderId, categoria, tipo);
        if (!tipoId) return []; // todavía no se subió nada de este tipo
        // Los PDFs están en las carpetas de cada año (y los más viejos, sueltos en el tipo)
        const padres = [tipoId, ...(await carpetas.carpetasAnio(tipoId))];
        const res = await drive.files.list({
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
          corpora: 'allDrives',
          q: `(${padres.map((id) => `'${id}' in parents`).join(' or ')}) and ${CONSULTA_LISTA} and trashed = false`,
          fields: `files(${CAMPOS_DOC})`,
          orderBy: 'createdTime desc',
          pageSize: 1000,
        });
        // Los accesos directos se cambian por los datos de su original (publicados desde otra carpeta)
        const docs = await Promise.all(
          (res.data.files ?? []).map((f) => (f.mimeType === ATAJO ? resolverAtajo(f) : aDocumento(f))),
        );
        return docs.filter(Boolean);
      });
    },

    async subir(categoria, tipo, { nombre, contenido, mime, datos }, email) {
      const properties = { subidoPor: email ?? '' };
      for (const [clave, valor] of Object.entries(aPropiedades(datos))) {
        if (valor !== null) properties[clave] = valor;
      }
      return conReintento(async () => {
        const anio = datos.fechaRealizacion.slice(0, 4);
        const carpetaId = await carpetas.carpetaDestino(rootFolderId, categoria, tipo, anio);
        const res = await drive.files.create({
          supportsAllDrives: true,
          requestBody: {
            name: nombre,
            mimeType: mime, // el mismo que el archivo: así Drive no lo convierte
            parents: [carpetaId],
            properties,
          },
          media: { mimeType: mime, body: Readable.from(contenido) },
          fields: CAMPOS_DOC,
        });
        return aDocumento(res.data);
      });
    },

    /**
     * Un documento con sus datos (comprueba que esté en Documentos generales).
     * Trae también ubicacion: { categoria, tipo } (nombres de las carpetas), para uso interno.
     */
    async obtener(id, permitir) {
      const { archivo, categoria, tipo } = await verificarUbicacion(id, permitir);
      return { ...aDocumento(archivo), ubicacion: { categoria, tipo } };
    },

    /** Cambia el nombre y los datos (no el PDF). Si cambió el año de realización, lo pasa a esa carpeta. */
    async actualizar(id, { nombre, datos }, permitir) {
      const { archivo, tipoId } = await verificarUbicacion(id, permitir);
      return conReintento(async () => {
        const destino = await carpetas.carpetaAnio(tipoId, datos.fechaRealizacion.slice(0, 4));
        const actual = archivo.parents[0];
        const res = await drive.files.update({
          fileId: id,
          supportsAllDrives: true,
          ...(destino !== actual && { addParents: destino, removeParents: actual }),
          requestBody: { name: nombre, properties: aPropiedades(datos) },
          fields: CAMPOS_DOC,
        });
        return aDocumento(res.data);
      });
    },

    /**
     * Devuelve { nombre, mime, flujo } para mandar el archivo al navegador.
     * Con un acceso directo: alcanza con poder ver la carpeta donde está publicado (así el personal
     * de Clientes descarga sin ver Análisis), y se manda el original, que también tiene que estar
     * dentro de Documentos generales.
     */
    async descargar(id, permitir) {
      let { archivo } = await verificarUbicacion(id, permitir, { atajos: true });
      if (archivo.mimeType === ATAJO) {
        const origenId = archivo.shortcutDetails?.targetId ?? archivo.properties?.origen;
        if (!origenId) throw new ErrorHttp(404, 'El documento no existe.');
        ({ archivo } = await verificarUbicacion(origenId));
      }
      const res = await drive.files.get(
        { fileId: archivo.id, alt: 'media', supportsAllDrives: true },
        { responseType: 'stream' },
      );
      return { nombre: archivo.name, mime: archivo.mimeType, flujo: res.data };
    },

    /** Dónde está publicado un documento: ["clientes/general", …] (sin contar su carpeta). */
    async publicaciones(id) {
      await verificarUbicacion(id);
      return [...new Set((await atajosDe(id)).map((a) => a.properties?.destino).filter(Boolean))];
    },

    /**
     * Deja el documento publicado exactamente en "destinos" ([{ categoria, tipo }] ya validados):
     * crea los accesos directos que faltan y manda a la papelera los que sobran.
     * Su propia carpeta se ignora. Devuelve la lista nueva como publicaciones().
     */
    async publicar(id, destinos, email) {
      const { archivo, categoria, tipo } = await verificarUbicacion(id);
      const datos = desdePropiedades(archivo);
      const anio = (datos.fechaRealizacion ?? archivo.createdTime ?? '').slice(0, 4) || String(new Date().getFullYear());

      const deseados = new Map(
        destinos
          .filter((d) => !(d.categoria.nombre === categoria && d.tipo.nombre === tipo))
          .map((d) => [`${d.categoria.id}/${d.tipo.id}`, d]),
      );
      const actuales = await atajosDe(id);

      // Sobran: a la papelera (también los repetidos, si los hubiera)
      const vistos = new Set();
      for (const a of actuales) {
        const clave = a.properties?.destino;
        if (deseados.has(clave) && !vistos.has(clave)) {
          vistos.add(clave);
          continue;
        }
        await drive.files.update({ fileId: a.id, supportsAllDrives: true, requestBody: { trashed: true } });
      }

      // Faltan: se crean en Documentos generales / Categoría / Tipo / Año (como un archivo más)
      for (const [clave, d] of deseados) {
        if (vistos.has(clave)) continue;
        await conReintento(async () => {
          const carpetaId = await carpetas.carpetaDestino(rootFolderId, d.categoria, d.tipo, anio);
          await drive.files.create({
            supportsAllDrives: true,
            requestBody: {
              name: archivo.name,
              mimeType: ATAJO,
              parents: [carpetaId],
              shortcutDetails: { targetId: id },
              properties: {
                origen: id,
                destino: clave,
                desde: recortar(`${categoria} › ${tipo}`, 110),
                publicadoPor: recortar(email ?? '', 100),
              },
            },
            fields: 'id',
          });
        });
      }
      return [...deseados.keys()];
    },

    /**
     * Manda el documento a la papelera de la Unidad compartida (no lo borra para siempre):
     * desde Drive se puede recuperar durante 30 días (mejora sugerida "Papelera").
     */
    async eliminar(id, permitir) {
      const { archivo } = await verificarUbicacion(id, permitir, { atajos: true });
      if (archivo.mimeType === ATAJO) {
        // En Clientes nadie elimina ni quita: se saca desde la carpeta original (PUT publicaciones)
        throw new ErrorHttp(
          403,
          'Desde Clientes no se puede quitar. El administrador lo saca desde la carpeta original, con el botón "Clientes…".',
        );
      }
      // Al borrar el original se quitan también sus publicaciones (si no, quedarían rotas)
      for (const a of await atajosDe(id)) {
        await drive.files.update({ fileId: a.id, supportsAllDrives: true, requestBody: { trashed: true } });
      }
      await drive.files.update({ fileId: id, supportsAllDrives: true, requestBody: { trashed: true } });
    },
  };
}
