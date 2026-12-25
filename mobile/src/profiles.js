import {HttpError, badRequest, conflict, notFound} from './local-api/http.js';

// Perfis (por exemplo, um por pessoa): cada um tem o proprio banco, com lancamentos, contas, categorias, orcamentos e
// backups separados. Porta de ProfileService, do back-end Java. O idioma vale para o app todo.
// Remover um perfil o manda primeiro para a LIXEIRA (nada e apagado); de la ele volta ou e excluido de vez.
// Aqui so ha a logica; o armazenamento e a abertura de cada banco vem de fora (browser.js no app, memoria nos testes).

export const MAIN = 'main';
export const MAX_PROFILES = 10;
export const MAX_NAME = 40;
const LANGUAGES = ['pt', 'en', 'es'];

const cleanName = raw => {
    const name = String(raw ?? '').trim().replace(/\s+/g, ' ');
    if (!name) throw badRequest('Dê um nome ao perfil.');
    if (name.length > MAX_NAME) throw badRequest(`O nome pode ter no máximo ${MAX_NAME} caracteres.`);
    return name;
};

export class Profiles {
    /**
     * @param storage     {readMeta(), writeMeta(meta), deleteProfile(id), deleteAll()}: lista de perfis e dados de cada um
     * @param openRuntime async (id, languageStore) => runtime {api, flush(), close()}: abre (ou cria) o banco do perfil
     * @param newId       gera o id de um perfil novo (8 letras/numeros)
     * @param now         () => milissegundos (os testes controlam)
     */
    constructor({storage, openRuntime, newId = () => crypto.randomUUID().replaceAll('-', '').slice(0, 8), now = () => Date.now()}) {
        this.storage = storage;
        this.openRuntime = openRuntime;
        this.newId = newId;
        this.now = now;
        this.meta = null;
        this.runtime = null;
        this.lease = null; // o banco do perfil em uso (ver "abrir bancos")
        this.opened = new Map();
        this.languageStore = {get: () => this.meta?.language ?? 'pt', set: language => this.setLanguage(language)};
    }

    async init() {
        const stored = await this.storage.readMeta();
        this.meta = {ids: [], names: {}, last: MAIN, language: 'pt', ...(stored ?? {})};
        this.meta.trashed ??= {};
        for (const key of ['sync', 'updated', 'sent', 'purged']) delete this.meta[key]; // do sync das versoes antigas
        if (!LANGUAGES.includes(this.meta.language)) this.meta.language = 'pt';
        if (!this.exists(this.meta.last)) this.meta.last = MAIN;
        await this.use(await this.acquire(this.meta.last));
        return this;
    }

    get current() { return this.meta.last; }

    // ---- listas ----

    /** Os perfis em uso (os da lixeira nao entram). */
    list() {
        return [{id: MAIN, name: this.meta.names[MAIN] ?? 'Principal'},
            ...this.meta.ids.filter(id => !this.meta.trashed[id]).map(id => ({id, name: this.meta.names[id] ?? id}))];
    }

    trashed() {
        return this.meta.ids.filter(id => this.meta.trashed[id])
            .map(id => ({id, name: this.meta.names[id] ?? id, trashedAt: this.meta.trashed[id]}));
    }

    /** Em uso: ninguem troca para um perfil da lixeira. */
    exists(id) { return id === MAIN || (this.meta.ids.includes(id) && !this.meta.trashed[id]); }

    /** Em uso ou na lixeira. */
    existsAny(id) { return id === MAIN || this.meta.ids.includes(id); }

    snapshot() {
        return {profiles: this.list(), trashed: this.trashed(), current: this.current, language: this.meta.language};
    }

    async save() { await this.storage.writeMeta(this.meta); }

    setLanguage(language) {
        if (!LANGUAGES.includes(language)) throw badRequest('Idioma inválido.');
        this.meta.language = language;
        return this.save();
    }

    requireFreeName(name, exceptId) {
        if (this.list().some(p => p.id !== exceptId && p.name.toLowerCase() === name.toLowerCase())) throw conflict('Já existe um perfil com esse nome.');
    }

    /** O nome, ou "nome (2)", "nome (3)"... quando outro perfil em uso ja o tem. */
    freeName(name, exceptId) {
        const taken = new Set(this.list().filter(p => p.id !== exceptId).map(p => p.name.toLowerCase()));
        let candidate = name;
        for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
            const suffix = ` (${n})`;
            candidate = name.slice(0, MAX_NAME - suffix.length) + suffix;
        }
        return candidate;
    }

    inUseCount() { return 1 + this.meta.ids.filter(id => !this.meta.trashed[id]).length; }

    // ---- abrir bancos ----
    // Cada perfil tem no maximo UM banco aberto, dividido entre quem precisa dele (a tela e uma restauracao, por exemplo). Com dois
    // abertos ao mesmo tempo, o ultimo a gravar o arquivo apagaria o que o outro salvou. Ele so fecha quando o ultimo solta.

    async acquire(id) {
        let lease = this.opened.get(id);
        if (!lease) {
            lease = {id, users: 0, runtime: null, opening: this.openRuntime(id, this.languageStore)};
            this.opened.set(id, lease);
        }
        lease.users++;
        try {
            lease.runtime = await lease.opening;
            return lease;
        } catch (e) {
            lease.users--;
            if (this.opened.get(id) === lease) this.opened.delete(id);
            throw e;
        }
    }

    /** Grava o que mudou e, se ninguem mais usa o banco, fecha. */
    async release(lease) {
        try {
            await lease.runtime.flush();
        } finally {
            if (--lease.users === 0) {
                if (this.opened.get(lease.id) === lease) this.opened.delete(lease.id);
                lease.runtime.close();
            }
        }
    }

    /** O banco passa a ser o da tela; o anterior e solto. */
    async use(lease) {
        const before = this.lease;
        this.lease = lease;
        this.runtime = lease.runtime;
        this.meta.last = lease.id;
        if (before) await this.release(before);
    }

    /** Grava tudo que estiver aberto (o app esta saindo da tela). */
    async flushAll() {
        await Promise.all([...this.opened.values()].map(lease => lease.runtime?.flush()));
    }

    /** Cria o banco (com os dados iniciais) de um perfil novo, sem passar a usa-lo. */
    async createDatabase(id) {
        await this.release(await this.acquire(id));
    }

    /** Passa a usar o perfil: grava o que estava pendente no atual, fecha-o e abre o outro. */
    async select(id) {
        if (!this.exists(id)) throw notFound('Perfil não encontrado.');
        if (id !== this.meta.last) {
            await this.runtime.flush();
            await this.use(await this.acquire(id));
        }
        await this.save();
    }

    /** Roda fn com o banco de um perfil (o em uso, ou um aberto so por um instante). Grava o que fn alterar. */
    async withRuntime(id, fn) {
        if (!this.existsAny(id)) throw notFound('Perfil não encontrado.');
        const lease = await this.acquire(id);
        try {
            return await fn(lease.runtime);
        } finally {
            await this.release(lease);
        }
    }

    // ---- criar, renomear, lixeira ----

    register(id, name) {
        this.meta.ids.push(id);
        this.meta.names[id] = name;
    }

    /** Cria um perfil vazio sem passar a usa-lo (por exemplo, para restaurar um backup nele). */
    async createQuiet(rawName) {
        const name = cleanName(rawName);
        if (this.inUseCount() >= MAX_PROFILES) throw badRequest(`Limite de ${MAX_PROFILES} perfis atingido.`);
        this.requireFreeName(name, null);
        const id = this.newId();
        await this.createDatabase(id);
        this.register(id, name);
        await this.save();
        return {id, name};
    }

    /** Cria um perfil vazio (com as categorias e formas de pagamento padrao) e ja passa a usa-lo. */
    async create(rawName) {
        const name = cleanName(rawName);
        if (this.inUseCount() >= MAX_PROFILES) throw badRequest(`Limite de ${MAX_PROFILES} perfis atingido.`);
        this.requireFreeName(name, null);
        const id = this.newId();
        await this.runtime.flush();
        const next = await this.acquire(id); // cria o banco e os dados iniciais
        await next.runtime.flush();
        this.register(id, name);
        await this.use(next);
        await this.save();
        return {id, name};
    }

    async rename(id, rawName) {
        if (!this.existsAny(id)) throw notFound('Perfil não encontrado.');
        const name = cleanName(rawName);
        this.requireFreeName(name, id);
        this.meta.names[id] = name;
        await this.save();
    }

    /** Manda o perfil para a lixeira: some do app, nada e apagado, e da para restaurar. */
    async remove(id) {
        if (id === MAIN) throw badRequest('O perfil principal não pode ser removido.');
        if (!this.exists(id)) throw notFound('Perfil não encontrado.');
        if (id === this.meta.last) await this.select(MAIN);
        this.meta.trashed[id] = this.now();
        await this.save();
    }

    /** Tira da lixeira (o nome ganha um numero se outro perfil o tomou nesse meio tempo). */
    async restore(id) {
        if (!this.meta.ids.includes(id) || !this.meta.trashed[id]) throw notFound('Perfil não encontrado na lixeira.');
        this.meta.names[id] = this.freeName(this.meta.names[id] ?? id, id);
        delete this.meta.trashed[id];
        await this.save();
        return {id, name: this.meta.names[id]};
    }

    /** Exclui de vez um perfil que esta na lixeira: apaga os dados dele. */
    async purge(id) {
        if (!this.meta.ids.includes(id) || !this.meta.trashed[id]) throw badRequest('Só dá para excluir de vez um perfil que está na lixeira.');
        await this.forget(id);
        await this.save();
        await this.storage.deleteProfile(id);
    }

    async forget(id) {
        if (id === this.meta.last) await this.select(MAIN);
        this.meta.ids = this.meta.ids.filter(x => x !== id);
        for (const key of ['names', 'trashed']) delete this.meta[key][id];
    }

    /** Apaga tudo (todos os perfis e a lista) e recomeca com um perfil principal vazio. Usado por "esqueci a senha". */
    async wipeAll() {
        this.runtime.close();
        await this.storage.deleteAll();
        this.meta = {ids: [], names: {}, last: MAIN, language: this.meta.language, trashed: {}};
        this.opened.clear();
        this.lease = null;
        await this.use(await this.acquire(MAIN));
        await this.runtime.flush();
        await this.save();
    }

    /** Rotas /profiles e /app/language. Devolve {status, body} ou null se a rota nao for de perfis. */
    async handle(method, path, body) {
        if (path === '/app/language') {
            if (method !== 'PUT') throw new HttpError(405, 'Método não permitido.');
            await this.setLanguage(body?.language);
            return {status: 200, body: this.snapshot()};
        }
        const m = /^\/profiles(?:\/([^/]+)(\/switch|\/restore|\/purge)?)?$/.exec(path);
        if (!m) return null;
        const [, rawId, action] = m;
        const id = rawId && decodeURIComponent(rawId);
        const ok = () => ({status: 200, body: this.snapshot()});
        if (!id) {
            if (method === 'GET') return ok();
            if (method === 'POST') { await this.create(body?.name); return ok(); }
        } else if (action === '/switch') {
            if (method === 'POST') { await this.select(id); return ok(); }
        } else if (action === '/restore') {
            if (method === 'POST') { await this.restore(id); return ok(); }
        } else if (action === '/purge') {
            if (method === 'DELETE') { await this.purge(id); return ok(); }
        } else if (method === 'PUT') {
            await this.rename(id, body?.name);
            return ok();
        } else if (method === 'DELETE') {
            await this.remove(id);
            return ok();
        }
        throw new HttpError(405, 'Método não permitido.');
    }
}
