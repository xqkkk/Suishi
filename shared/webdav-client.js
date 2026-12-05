/**
 * 坚果云 WebDAV 客户端（桌面端 / 手机端共用）
 *
 * 网络层通过 transport 注入，因为三端能用的 HTTP 方式不一样：
 *   - Electron  -> Node 的 https 模块
 *   - Android  -> ChronicleWebDav / OkHttp（支持 WebDAV 方法，不受 CORS 限制）
 *   - 普通浏览器 -> fetch（坚果云没有 CORS 头，仅用于本地调试）
 */
(function (root, factory) {
    const api = factory(root.ChronicleRequestBudget || (typeof module === 'object' && module.exports ? require('./sync-request-budget') : null));
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.CalendarWebDAV = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Budget) {
    'use strict';
    const T = (text, params, context) => { let lib = globalThis.ChronicleI18n; if (!lib && typeof require === 'function') { try { lib = require('./i18n.js'); } catch (_) { lib = null; } } return lib ? lib.t(text, params, context) : String(text).replace(/\{(\w+)(?:\|\w+)?\}/g, (whole, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name] ?? '') : whole); };

    const DEFAULT_BASE_URL = 'https://dav.jianguoyun.com/dav';

    function encodeBase64(text) {
        if (typeof Buffer !== 'undefined') {
            return Buffer.from(text, 'utf8').toString('base64');
        }
        // 浏览器环境：先转成 UTF-8 字节再 base64，避免非 ASCII 字符报错
        const bytes = new TextEncoder().encode(text);
        let binary = '';
        bytes.forEach(function (b) { binary += String.fromCharCode(b); });
        return btoa(binary);
    }

    /** 只对路径分段做转义，保留分隔符 */
    function encodePath(segment) {
        return String(segment).split('/').map(encodeURIComponent).join('/');
    }

    /**
     * 解析 PROPFIND 的 multistatus 响应。
     * 坚果云返回的命名空间前缀是 d:，这里放宽成任意前缀以防日后变化。
     */
    function parsePropfind(xml) {
        const entries = [];
        const blocks = String(xml || '').split(/<[a-zA-Z0-9]*:?response[\s>]/).slice(1);

        blocks.forEach(function (block) {
            const href = matchTag(block, 'href');
            if (!href) return;

            const isCollection = /<[a-zA-Z0-9]*:?collection\s*\/?>/.test(block);
            const name = decodeURIComponent(href.replace(/\/+$/, '').split('/').pop() || '');

            entries.push({
                href: href,
                name: name,
                isCollection: isCollection,
                etag: stripEtag(matchTag(block, 'getetag')),
                etagRaw: matchTag(block, 'getetag'),
                size: Number(matchTag(block, 'getcontentlength')) || 0,
                lastModified: matchTag(block, 'getlastmodified') || ''
            });
        });

        return entries;
    }

    function matchTag(text, tag) {
        const re = new RegExp('<[a-zA-Z0-9]*:?' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/[a-zA-Z0-9]*:?' + tag + '>');
        const found = re.exec(text);
        return found ? found[1].trim() : '';
    }

    /** ETag 可能带引号或 W/ 前缀，统一去掉便于比较 */
    function stripEtag(value) {
        return String(value || '').replace(/^W\//i, '').replace(/^"|"$/g, '');
    }

    function create(options) {
        const config = options || {};
        const transport = config.transport;
        if (typeof transport !== 'function') {
            throw new Error(T('WebDAV 客户端需要一个 transport 实现'));
        }

        const baseUrl = String(config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
        const folder = String(config.folder || 'CalendarSync').replace(/^\/+|\/+$/g, '');
        const authHeader = 'Basic ' + encodeBase64(String(config.username || '') + ':' + String(config.password || ''));
        const folderUrl = baseUrl + '/' + encodePath(folder) + '/';
        let Traffic = typeof globalThis !== 'undefined' ? globalThis.CalendarSyncTraffic : null;
        if (!Traffic && typeof require === 'function' && typeof module === 'object' && module.exports) Traffic = require('./sync-traffic');
        const trafficIdentity = { endpoint: baseUrl, username: String(config.username || '') };

        // Keep only bounded error fields, never a provider body, URL, headers,
        // credentials or a reflected archive. A 403 alone proves no specific
        // quota/permission cause; the provider's actual reason stays separate.
        function providerError(res) {
            const decode = value => String(value || '').replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
                .replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (_, n) => { const code = /^x/i.test(n) ? parseInt(n.slice(1), 16) : Number(n); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''; })
                .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
            function safe(value, limit) {
                if (typeof value !== 'string' && typeof value !== 'number') return '';
                let text = decode(value).slice(0, 2048);
                const archiveProbe = text.replace(/\\+/g, '').replace(/&quot;|%22/gi, '"').replace(/%3a/gi, ':');
                if (/"(?:doc|diary|tables|content)"\s*:/i.test(archiveProbe)) return '';
                const secrets = [String(config.username || ''), String(config.password || ''), authHeader, authHeader.slice(6)]
                    .filter(Boolean).flatMap(value => [value, encodeURIComponent(value)]).sort((a, b) => b.length - a.length);
                for (const secret of secrets) text = text.split(secret).join(T('[已隐藏]'));
                return text.replace(/(?:Basic|Bearer)\s+[A-Za-z0-9+/=_-]+/gi, T('[认证信息]'))
                    .replace(/https?:\/\/[^\s<>"']+/gi, T('[服务器地址]'))
                    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, T('[账号]'))
                    .replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
            }
            const body = typeof res.body === 'string' ? res.body.slice(0, 16384).trim() : '';
            let code = '', message = '';
            if (body.startsWith('{')) {
                try {
                    const data = JSON.parse(body), error = data.error && typeof data.error === 'object' ? data.error : {};
                    code = data.code ?? data.errorCode ?? data.error_code ?? error.code;
                    message = data.message ?? data.errorMessage ?? data.error_description ?? error.message ?? (typeof data.error === 'string' ? data.error : '');
                } catch (_) { /* Malformed bodies are not diagnostic text. */ }
            } else if (body.includes('<')) {
                code = matchTag(body, 'errorcode') || matchTag(body, 'code');
                message = matchTag(body, 'message') || matchTag(body, 'responsedescription') || matchTag(body, 'title') || matchTag(body, 'h1');
            } else if (!body.startsWith('[')) message = body;
            code = safe(code, 80); if (!/^[A-Za-z0-9_.:-]+$/.test(code)) code = '';
            message = safe(message, 480);
            const headers = res.headers || {};
            let requestId = safe(headers['x-request-id'] || headers['X-Request-Id'] || headers['x-correlation-id'], 128);
            if (!/^[A-Za-z0-9_.:-]+$/.test(requestId)) requestId = '';
            return { code, message, requestId };
        }
        function uploadError(res, name) {
            const provider = providerError(res), status = Number(res.status);
            let message = status === 401 ? T('坚果云认证失败，请检查账号与应用密码') : status === 507 ? T('坚果云空间或流量配额已用尽') : T('上传 {name} 失败：HTTP {status}', { name, status });
            const traffic = status === 403 && /^The upstream traffic rate is exhausted\. The free rate is (\d+) while you want to consume (\d+)\.?$/i.exec(provider.message);
            const remaining = traffic ? Number(traffic[1]) : NaN, required = traffic ? Number(traffic[2]) : NaN;
            let exhausted = false;
            if (traffic && Number.isSafeInteger(remaining) && Number.isSafeInteger(required) && remaining >= 0 && required > remaining) {
                const size = bytes => bytes < 1024 * 1024 ? Math.round(bytes / 1024) + ' KB' : (bytes / (1024 * 1024)).toFixed(1) + ' MB';
                message = T('上传失败（HTTP 403）：坚果云上传流量不足，剩余约 {remaining}，本次约 {required}。恢复额度后可重试。', { remaining: size(remaining), required: size(required) });
                exhausted = true;
            } else if (provider.code || provider.message) message = T('{message}；服务器：{detail}', { message, detail: [provider.code, provider.message].filter(Boolean).join(' · ') });
            const error = new Error(message); error.httpStatus = error.status = status; error.method = 'PUT'; error.provider = provider;
            // 与界面语言无关的标记：同步概览据此判断“流量不足”，不必匹配提示文字。
            if (exhausted) error.reason = 'traffic-exhausted';
            return error;
        }

        function fileUrl(name) {
            return folderUrl + encodeURIComponent(name);
        }

        function send(method, url, extra) {
            const settings = extra || {};
            const headers = Object.assign({
                Authorization: authHeader,
                'User-Agent': 'MyCalendarSync/1.0'
            }, settings.headers || {});

            const request = {
                method: method,
                url: url,
                headers: headers,
                body: settings.body || null,
                // 图片走二进制通道，各端的 transport 需要按 base64 收发
                binaryBase64: settings.binaryBase64 || null,
                wantBinary: Boolean(settings.wantBinary),
                trafficEndpoint: baseUrl, trafficUsername: trafficIdentity.username,
                trafficSource: config.trafficSource || null
            };
            return transport(request).then(async function (res) {
                // Traffic is a local diagnostic; a ledger failure cannot turn a
                // confirmed remote PUT into a failed business transaction.
                const collector = config.traffic || Traffic?.getAdapter();
                if (method === 'PUT' && collector && res.trafficRecorded !== true) {
                    try {
                        if (Number(res.status) >= 200 && Number(res.status) < 300) await collector.record({ ...trafficIdentity, bytes: Traffic.bodyBytes(request), source: Traffic.classify(url, request.trafficSource), at: Date.now() });
                        else {
                            const account = Traffic.quotaFromResponse(res, providerError(res).message, Date.now());
                            if (account) await collector.observeQuota({ ...trafficIdentity, account });
                        }
                    } catch (_) { /* Report retains a tracking warning; remote success stays success. */ }
                }
                // 坚果云免费版限流是每 30 分钟 600 次请求，超了会返回 429 / 503。
                // 单独识别出来，让上层退避并给出能看懂的提示。
                if (res.status === 429 || res.status === 503) {
                    if(Budget){const error=Budget.responseError(Number(res.status),res.headers);if(res.retryAt>error.retryAt){error.retryAt=res.retryAt;error.message=Budget.message(error);}throw error;}
                    const error=new Error(T('同步请求较多，稍后自动继续'));Object.assign(error,{deferred:true,rateLimited:res.status===429,httpStatus:res.status,retryAt:Date.now()+300000,reason:res.status===429?'rate-limit':'service-busy'});throw error;
                }
                return res;
            });
        }

        let listLimit = null; try { if(new URL(baseUrl).hostname.toLowerCase()==='dav.jianguoyun.com')listLimit=750; } catch (_) {}
        return {
            listLimit,
            folderUrl: folderUrl,
            // Read-only diagnostic helper; returns bounded, redacted fields.
            parseProviderError: providerError,

            /** 建同步目录；已存在会返回 405，视为成功 */
            ensureFolder: function () {
                return send('MKCOL', folderUrl).then(function (res) {
                    if (res.status === 201 || res.status === 405) return true;
                    if (res.status === 401) throw new Error(T('坚果云认证失败，请检查账号与应用密码'));
                    throw new Error(T('创建同步目录失败：HTTP {status}', { status: res.status }));
                });
            },

            /**
             * 列出目录下的文件及其 ETag，一次请求拿到全部设备的状态。
             * 默认只返回同步用的 .json；传 { all: true } 可列出全部（清理图片时用）。
             */
            list: function (options) {
                const settings = options || {};
                const target = settings.sub ? folderUrl + encodePath(settings.sub) + '/' : folderUrl;

                return send('PROPFIND', target, {
                    headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' }
                }).then(function (res) {
                    if (res.status === 404) {const empty=[];Object.defineProperty(empty,'missing',{value:true});return empty;}
                    if (res.status === 401) throw new Error(T('坚果云认证失败，请检查账号与应用密码'));
                    if (res.status !== 207 && res.status !== 200) {
                        throw new Error(T('列举同步目录失败：HTTP {status}', { status: res.status }));
                    }
                    if (!/<[a-zA-Z0-9]*:?multistatus[\s>]/i.test(String(res.body||''))) throw new Error(T('服务器目录响应格式无效，未作为同步基线'));
                    const parsed = parsePropfind(res.body);
                    if(listLimit && parsed.length>=listLimit)throw new Error(T('同步目录达到服务器单次列表上限，无法确认完整基线；本机待同步内容已保留'));
                    const files = parsed.filter(function (entry) {
                        if (entry.isCollection) return false;
                        return settings.all ? true : /\.json$/i.test(entry.name);
                    });
                    Object.defineProperty(files,'resourceCount',{value:parsed.length,enumerable:false});return files;
                });
            },

            /** 删除任意相对路径（可带子目录），供清理图片使用 */
            removePath: function (path) {
                return send('DELETE', folderUrl + encodePath(path)).then(function (res) {
                    return res.status === 204 || res.status === 200 || res.status === 404;
                });
            },

            /**
             * 下载文件。传入 knownEtag 时若内容未变会返回 304，
             * 这样绝大多数轮询只花几百字节。
             */
            get: function (name, knownEtag) {
                const headers = {};
                if (knownEtag) headers['If-None-Match'] = knownEtag;

                return send('GET', fileUrl(name), { headers: headers }).then(function (res) {
                    if (res.status === 304) return { status: 304, content: null, etag: knownEtag };
                    if (res.status === 404) return { status: 404, content: null, etag: null };
                    if (res.status !== 200) throw new Error(T('下载 {name} 失败：HTTP {status}', { name, status: res.status }));
                    return {
                        status: 200,
                        content: res.body,
                        etag: stripEtag(res.headers && (res.headers.etag || res.headers.ETag)),
                        etagRaw: res.headers && (res.headers.etag || res.headers.ETag) || null
                    };
                });
            },

            put: function (name, content, options) {
                return send('PUT', fileUrl(name), {
                    headers: { 'Content-Type': 'application/json; charset=utf-8', ...(options?.ifNoneMatch?{'If-None-Match':options.ifNoneMatch}:{}) },
                    body: content
                }).then(function (res) {
                    if (res.status === 201 || res.status === 204 || res.status === 200) {
                        return { etag: stripEtag(res.headers && (res.headers.etag || res.headers.ETag)) };
                    }
                    throw uploadError(res, name);
                });
            },

            remove: function (name, options) {
                const tag=options?.ifMatch;
                // 按服务器原样回传强 ETag：坚果云给不带引号的值并按原样比较，其他服务器带引号；弱值或含空白、逗号、引号的值一律拒绝。
                if(tag&&(/^W\//i.test(tag)||!/^(?:"[\x21\x23-\x7e]+"|[\x21\x23-\x2b\x2d-\x7e]+)$/.test(tag)))throw new Error(T('缺少可用的强校验值，原同步文件已保留'));
                return send('DELETE', fileUrl(name), {headers:tag?{'If-Match':tag}:{}}).then(function (res) {
                    return res.status === 204 || res.status === 200 || res.status === 404;
                });
            },

            /** 建子目录（存图片用），已存在返回 405 也算成功 */
            ensureSubFolder: function (sub) {
                const url = folderUrl + encodePath(sub) + '/';
                return send('MKCOL', url).then(function (res) {
                    if (res.status === 201 || res.status === 405) return true;
                    throw new Error(T('创建目录 {name} 失败：HTTP {status}', { name: sub, status: res.status }));
                });
            },

            /**
             * 上传图片。内容以 base64 文本形式存放（文件名 .b64）。
             *
             * 为什么不存原始二进制：手机端只能走 CapacitorHttp（WebView 里 fetch
             * 会被坚果云的 CORS 挡掉），而它的二进制收发在不同版本上行为不一致，
             * 很难保证正确。base64 走的是已经验证过的纯文本通道，两端行为完全一样。
             * 代价是体积多 33%，对每月 1GB 的额度来说可以接受。
             *
             * 图片按内容哈希命名，内容永不改变，所以已存在就直接跳过。
             */
            putMedia: function (path, base64) {
                const url = folderUrl + encodePath(path);
                return send('HEAD', url).then(function (head) {
                    if (head.status === 200) return { skipped: true };

                    return send('PUT', url, {
                        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
                        body: base64
                    }).then(function (res) {
                        if (res.status === 201 || res.status === 204 || res.status === 200) {
                            return { skipped: false };
                        }
                        if (res.status === 507) throw new Error(T('坚果云空间或流量配额已用尽'));
                        throw new Error(T('上传图片失败：HTTP {status}', { status: res.status }));
                    });
                });
            },

            /** 下载图片，返回 base64 字符串；不存在返回 null */
            getMedia: function (path) {
                const url = folderUrl + encodePath(path);
                return send('GET', url).then(function (res) {
                    if (res.status === 404) return null;
                    if (res.status !== 200) throw new Error(T('下载图片失败：HTTP {status}', { status: res.status }));
                    return (res.body || '').trim();
                });
            }
        };
    }

    // ---------------------------------------------------------------
    // 各端的 transport 实现
    // ---------------------------------------------------------------

    /** Electron / Node：用 https 模块，不受 CORS 影响 */
    function createNodeTransport(nodeRequire, options = {}) {
        const https = nodeRequire('https');
        const http = nodeRequire('http');
        const urlModule = nodeRequire('url');

        const perform = function (request) {
            return new Promise(function (resolve, reject) {
                const parsed = new urlModule.URL(request.url);
                const client = parsed.protocol === 'http:' ? http : https;
                const payload = request.binaryBase64
                    ? Buffer.from(request.binaryBase64, 'base64')
                    : (request.body ? Buffer.from(request.body, 'utf8') : null);
                const headers = Object.assign({}, request.headers);
                if (payload) headers['Content-Length'] = payload.length;

                const req = client.request({
                    protocol: parsed.protocol,
                    host: parsed.hostname,
                    port: parsed.port || undefined,
                    path: parsed.pathname + parsed.search,
                    method: request.method,
                    headers: headers,
                    timeout: 60000
                }, function (res) {
                    const chunks = [];
                    res.on('data', function (chunk) { chunks.push(chunk); });
                    // A disconnect after the response headers is reported on
                    // IncomingMessage, not necessarily on ClientRequest. Such
                    // a response has no 'end', so leaving it unobserved keeps
                    // the sync flight pending forever and prevents retries.
                    const interrupted = () => reject(new Error(T('同步响应中断，请检查网络后重试')));
                    res.on('error', interrupted);
                    res.on('close', function () { if (res.complete === false) interrupted(); });
                    res.on('end', function () {
                        if (res.complete === false) { interrupted(); return; }
                        const buffer = Buffer.concat(chunks);
                        resolve({
                            status: res.statusCode,
                            headers: res.headers,
                            body: request.wantBinary ? '' : buffer.toString('utf8'),
                            base64: request.wantBinary ? buffer.toString('base64') : null
                        });
                    });
                });

                req.on('timeout', function () { req.destroy(new Error(T('请求超时'))); });
                req.on('error', reject);
                if (payload) req.write(payload);
                req.end();
            });
        };
        const gate=options.dataDir&&Budget?Budget.createNodeGate(nodeRequire,options):null;
        return request=>gate?gate(request,()=>perform(request)):perform(request);
    }

    /** Android 专用原生桥；PROPFIND / MKCOL 不能交给 CapacitorHttp。 */
    function createNativeTransport(nativeWebDav) {
        return function (request) {
            return nativeWebDav.request({
                url: request.url, method: request.method, headers: request.headers || {},
                body: request.body == null ? null : String(request.body),
                binaryBase64: request.binaryBase64 || null, wantBinary: Boolean(request.wantBinary),
                trafficEndpoint: request.trafficEndpoint || null, trafficUsername: request.trafficUsername || null,
                trafficSource: request.trafficSource || null,
                connectTimeout: 20000, readTimeout: 60000, callTimeout: 90000
            }).then(function (res) {
                if(res.requestDeferred){if(Budget)throw Budget.deferred(res);const error=new Error(res.message||T('请求较多，稍后自动继续同步'));Object.assign(error,res,{deferred:true});throw error;}
                const headers = {};
                Object.keys(res.headers || {}).forEach(function (key) { headers[key.toLowerCase()] = res.headers[key]; });
                return { status: Number(res.status), headers: headers, body: res.body || '', base64: res.base64 || null,
                    trafficRecorded: res.trafficRecorded === true, trafficQuota: res.trafficQuota || null };
            });
        };
    }

    /** 非 Android Capacitor 容器的兼容网络实现。 */
    function createCapacitorTransport(capacitorHttp) {
        return function (request) {
            const options = {
                url: request.url,
                method: request.method,
                headers: request.headers,
                connectTimeout: 60000,
                readTimeout: 60000
            };

            if (request.binaryBase64) {
                // 插件支持直接发 base64 二进制体
                options.data = request.binaryBase64;
                options.dataType = 'file';
            } else if (request.body) {
                // 让插件原样传递字符串，不要按 JSON 再序列化一次
                options.data = request.body;
                options.dataType = 'string';
            }
            options.responseType = request.wantBinary ? 'arraybuffer' : 'text';

            return capacitorHttp.request(options).then(function (res) {
                const headers = {};
                Object.keys(res.headers || {}).forEach(function (key) {
                    headers[key.toLowerCase()] = res.headers[key];
                });
                // arraybuffer 模式下插件返回的就是 base64 字符串
                const base64 = request.wantBinary
                    ? (typeof res.data === 'string' ? res.data : '')
                    : null;
                return {
                    status: res.status,
                    headers: headers,
                    body: request.wantBinary ? '' :
                        (typeof res.data === 'string' ? res.data : JSON.stringify(res.data)),
                    base64: base64
                };
            });
        };
    }

    /** 浏览器 fetch：坚果云不返回 CORS 头，仅供本地开发用 */
    function createFetchTransport() {
        return function (request) {
            return fetch(request.url, {
                method: request.method,
                headers: request.headers,
                body: request.body || undefined
            }).then(function (res) {
                return res.text().then(function (body) {
                    const headers = {};
                    res.headers.forEach(function (value, key) { headers[key.toLowerCase()] = value; });
                    return { status: res.status, headers: headers, body: body };
                });
            });
        };
    }

    return {
        DEFAULT_BASE_URL: DEFAULT_BASE_URL,
        create: create,
        parsePropfind: parsePropfind,
        createNodeTransport: createNodeTransport,
        createNativeTransport: createNativeTransport,
        createCapacitorTransport: createCapacitorTransport,
        createFetchTransport: createFetchTransport
    };
});
