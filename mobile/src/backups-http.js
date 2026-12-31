import {HttpError} from './local-api/http.js';

// Rotas /backups do aplicativo do celular. As copias ficam guardadas no proprio aparelho (um "store" assincrono: o
// IndexedDB no app, a memoria nos testes) e podem ser salvas/compartilhadas como arquivo pelo front-end.
// Mesmas rotas do back-end Java (BackupController), mas o arquivo e JSON em vez de um script SQL do H2.

/** Quantas copias manuais (e de seguranca antes de restaurar) ficam guardadas. */
export const KEEP = 30;
export const KEEP_AUTOMATIC = 7;

const NAME = /^backup-(\d{8}-\d{6})(?:-(\d+))?(?:-antes-de-restaurar|-auto)?\.json$/;
const pad = n => String(n).padStart(2, '0');

/** Mais novo primeiro. O numero conta como numero: "-10" veio depois de "-2", e o primeiro do segundo nao tem numero. */
function newestNameFirst(left, right) {
    const [, leftStamp, leftNumber = '1'] = NAME.exec(left);
    const [, rightStamp, rightNumber = '1'] = NAME.exec(right);
    return rightStamp.localeCompare(leftStamp) || Number(rightNumber) - Number(leftNumber);
}

export function stampOf(date) {
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** Store em memoria com a mesma interface do IndexedDB; usado nos testes. */
export class MemoryBackupStore {
    constructor() { this.items = new Map(); }
    async list() { return [...this.items.values()].map(({name, createdAt, sizeBytes}) => ({name, createdAt, sizeBytes})); }
    async get(name) { return this.items.get(name) ?? null; }
    async put(entry) { this.items.set(entry.name, entry); }
    async delete(name) { this.items.delete(name); }
}

/**
 * folder (opcional): a pasta de backups que a pessoa escolheu, fora do app. Interface:
 * {get() -> {name} | null, pick() -> {name} | null, clear(), write(fileName, text), list() -> [nomes], remove(fileName)}.
 * folderPrefix: comeco do nome dos arquivos deste perfil na pasta ('' no perfil principal).
 */
export function createBackupHttp({backup, store, clock = () => new Date(), folder = null, folderPrefix = ''}) {
    let lastFolderError = null;
    let pending = Promise.resolve();
    const ownFile = name => name.startsWith(folderPrefix) && NAME.test(name.slice(folderPrefix.length));

    const list = async () => (await store.list()).sort((left, right) =>
        right.createdAt.localeCompare(left.createdAt) || newestNameFirst(left.name, right.name));

    /** Um backup de cada vez: dois ao mesmo tempo escolheriam o mesmo nome. */
    function enqueue(task) {
        const result = pending.then(task);
        pending = result.catch(() => {});
        return result;
    }

    function uniqueName(suffix, date, names) {
        const stamp = stampOf(date);
        let last = 0;
        for (const name of names) {
            const match = NAME.exec(name);
            if (match?.[1] === stamp) last = Math.max(last, Number(match[2] ?? 1));
        }
        return `backup-${stamp}${last ? `-${last + 1}` : ''}${suffix}.json`;
    }

    async function create(suffix = '') {
        const content = backup.dump();
        const date = clock();
        return enqueue(() => save(suffix, content, date));
    }

    async function save(suffix, content, date) {
        const names = (await store.list()).map(entry => entry.name);
        const target = folder && await folder.get().catch(() => null);
        if (target) { // sem conseguir listar a pasta, tenta gravar assim mesmo: melhor uma copia do que nenhuma
            const outside = await folder.list().catch(() => []);
            names.push(...outside.filter(ownFile).map(name => name.slice(folderPrefix.length)));
        }
        const entry = {name: uniqueName(suffix, date, names), createdAt: date.toISOString(), sizeBytes: new Blob([content]).size, content};
        await store.put(entry);
        await prune();
        const result = {name: entry.name, sizeBytes: entry.sizeBytes, createdAt: entry.createdAt};
        const copy = await copyToFolder(entry, target);
        if (copy.saved) result.folder = copy.saved;
        if (copy.error) result.folderError = copy.error;
        return result;
    }

    /** Copia o backup para a pasta escolhida. Nunca derruba o backup: se a pasta falhar, o erro volta junto para ser mostrado. */
    async function copyToFolder(entry, target) {
        if (!target) return {};
        try {
            await folder.write(folderPrefix + entry.name, entry.content);
            lastFolderError = null;
        } catch (e) {
            lastFolderError = e?.message || String(e); // fica para a tela de backup mostrar, mesmo quando foi o backup automatico
            return {error: lastFolderError};
        }
        await pruneFolder().catch(() => {}); // limpar e so conforto: falhar aqui nao e erro do backup
        return {saved: target.name};
    }

    /** Mesmas regras de quantas copias ficam (automaticas separadas das manuais), so nos arquivos que o app criou. */
    async function pruneFolder() {
        const mine = (await folder.list()).filter(ownFile).sort((left, right) =>
            newestNameFirst(left.slice(folderPrefix.length), right.slice(folderPrefix.length)));
        const auto = mine.filter(n => n.endsWith('-auto.json'));
        const manual = mine.filter(n => !n.endsWith('-auto.json'));
        for (const n of [...auto.slice(KEEP_AUTOMATIC), ...manual.slice(KEEP)]) await folder.remove(n);
    }

    async function handleFolder(method) {
        if (!folder) throw new HttpError(404, 'Escolher a pasta de backup só existe no aplicativo do celular.');
        const status = async changed => {
            const current = await folder.get();
            return {status: 200, body: {configured: !!current, name: current?.name ?? null, changed, error: lastFolderError}};
        };
        if (method === 'GET') return status(false);
        if (method === 'POST') { // abre o seletor; cancelar nao muda nada
            const picked = !!await folder.pick();
            if (picked) lastFolderError = null;
            return status(picked);
        }
        if (method === 'DELETE') {
            await folder.clear();
            lastFolderError = null;
            return {status: 204, body: null};
        }
        throw new HttpError(405, 'Método não permitido.');
    }

    /** Mantem as copias automaticas (as 7 mais novas) separadas das manuais, para uma nao expulsar a outra. */
    async function prune() {
        const all = await list();
        const auto = all.filter(b => b.name.endsWith('-auto.json'));
        const manual = all.filter(b => !b.name.endsWith('-auto.json'));
        for (const b of [...auto.slice(KEEP_AUTOMATIC), ...manual.slice(KEEP)]) await store.delete(b.name);
    }

    const requireName = name => {
        if (!NAME.test(name)) throw new HttpError(404, `Backup não encontrado: ${name}`);
        return name;
    };

    async function read(name) {
        const entry = await store.get(requireName(name));
        if (!entry) throw new HttpError(404, `Backup não encontrado: ${name}`);
        return entry.content;
    }

    /** Guarda uma copia do que existe agora e so entao substitui; se o arquivo for invalido nada muda (e a copia some). */
    async function restoreContent(content) {
        if (typeof content !== 'string' || !content.trim()) throw new HttpError(400, 'Dados inválidos.', {content: 'O arquivo está vazio.'});
        backup.parse(content); // recusa antes de guardar a copia de seguranca
        const safety = await create('-antes-de-restaurar');
        try {
            backup.restore(content);
        } catch (e) {
            await store.delete(safety.name);
            throw e;
        }
    }

    /** Devolve {status, body | text} ou null se a rota nao for de backup. */
    async function handle(method, path, body) {
        if (path !== '/backups' && !path.startsWith('/backups/')) return null;
        if (path === '/backups/folder') return handleFolder(method);
        const parts = path.split('/').filter(Boolean).slice(1).map(decodeURIComponent);
        if (parts.length === 0) {
            if (method === 'GET') return {status: 200, body: await list()};
            if (method === 'POST') return {status: 201, body: await create()};
        } else if (parts.length === 1 && parts[0] === 'restore' && method === 'POST') {
            await restoreContent(body?.content);
            return {status: 204, body: null};
        } else if (parts.length === 1 && method === 'GET') {
            return {status: 200, text: await read(parts[0]), contentType: 'application/json;charset=UTF-8'};
        } else if (parts.length === 1 && method === 'DELETE') {
            await store.delete(requireName(parts[0]));
            return {status: 204, body: null};
        } else if (parts.length === 2 && parts[1] === 'restore' && method === 'POST') {
            await restoreContent(await read(parts[0]));
            return {status: 204, body: null};
        }
        throw new HttpError(405, 'Método não permitido.');
    }

    /** Uma copia por dia, enquanto a configuracao "backup automatico" estiver ligada. */
    async function automaticIfDue(enabled) {
        if (!enabled) return false;
        return enqueue(async () => {
            const last = (await list()).find(b => b.name.endsWith('-auto.json'));
            const date = clock();
            if (last && date.getTime() - Date.parse(last.createdAt) < 24 * 60 * 60 * 1000) return false;
            await save('-auto', backup.dump(), date);
            return true;
        });
    }

    return {handle, create, automaticIfDue, restoreContent, read};
}
