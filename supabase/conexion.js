/* Sin conexión · estado de la conexión y función de red de Supabase (window.Net). Se carga ANTES de client.js.
   · Net.fetchFor(base): la función fetch que usa el cliente de Supabase.
       – Con conexión: la petición va al servidor tal cual. Si es una lectura guardable (offline-policy.js) y sale bien,
         se guarda una copia cifrada para ese usuario (offline-store.js). La app recibe SIEMPRE la respuesta real del servidor.
       – Sin conexión (la red falla, no un error del servidor): si es una lectura guardable y hay copia de ese usuario,
         se responde con la copia; si no, el error de red sigue su camino y cada sección muestra su aviso habitual.
       – Escrituras, /auth, funciones RPC…: nunca se guardan ni se inventan; sin red fallan como siempre.
   · Net.state(): { online, offlineData (se están mostrando copias), oldestAt (copia más antigua mostrada) }.
     Avisa con el evento 'netchange' en window. */
(function (global) {
  'use strict';
  var P = global.OfflinePolicy, S = global.OfflineStore;
  var st = { online: global.navigator ? global.navigator.onLine !== false : true, offlineData: false, oldestAt: null };
  var STORAGE_KEY = 'finanzas.auth';

  function emit() { try { global.dispatchEvent(new CustomEvent('netchange', { detail: state() })); } catch (e) {} }
  function state() { return { online: st.online, offlineData: st.offlineData, oldestAt: st.oldestAt }; }
  function setOnline() {
    if (st.online && !st.offlineData) return;
    st.online = true; st.offlineData = false; st.oldestAt = null; emit();
  }
  function setOffline(at) {
    lastNetFail = Date.now();
    var changed = st.online || (at && (!st.oldestAt || at < st.oldestAt)) || (at && !st.offlineData);
    st.online = false;
    if (at) { st.offlineData = true; st.oldestAt = st.oldestAt ? Math.min(st.oldestAt, at) : at; }
    if (changed) emit();
  }

  // Usuario de la sesión guardada en este navegador (sin tokens). Sirve para leer SUS copias cuando no hay red.
  function storedUser() { try { return P.storedUser(global.localStorage.getItem(STORAGE_KEY)); } catch (e) { return null; } }

  /* ¿Evitar que supabase-js intente renovar el token? Solo si el token guardado ya caducó Y no hay red (el navegador dice que no
     hay conexión, o la última petición falló por red hace menos de 15 s). Sin esto, supabase-js reintenta la renovación durante
     ~30 s antes de cada consulta. No toca la sesión: en cuanto vuelve la red, se renueva como siempre. */
  var lastNetFail = 0;
  function skipRefresh() {
    var exp; try { exp = P.storedExpiresAt(global.localStorage.getItem(STORAGE_KEY)); } catch (e) { exp = null; }
    if (!exp || exp * 1000 > Date.now() + 10000) return false;
    var offline = (global.navigator && global.navigator.onLine === false) || (!st.online && Date.now() - lastNetFail < 15000);
    return !!offline && !!storedUser();
  }

  function headersOf(input, init) {
    var h = new Headers((init && init.headers) || (input && input.headers) || undefined);
    return h;
  }
  function isNetworkError(e, init) {
    if (init && init.signal && init.signal.aborted) return false;
    return !!e && (e.name === 'TypeError' || /fetch|network|load failed/i.test(String(e.message || '')));
  }

  function fetchFor(base) {
    var native = global.fetch.bind(global);
    if (!P || !S || !S.available) return native;
    return function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || String(input);
      var method = (init && init.method) || (input && input.method) || 'GET';
      if (!P.cacheable(method, url, base)) {
        return native(input, init).then(function (res) { setOnline(); return res; }, function (e) { if (isNetworkError(e, init)) setOffline(); throw e; });
      }
      var h = headersOf(input, init), key = P.keyFor(method, url, h.get('Accept'), h.get('Prefer'));
      var tokenUser = P.jwtSub(h.get('Authorization'));
      return native(input, init).then(function (res) {
        setOnline();
        if (res.ok && tokenUser) {
          var range = res.headers.get('Content-Range');
          res.clone().text().then(function (body) { return S.putRead(tokenUser, key, { body: body, range: range }); }).catch(function () {});
        }
        return res;
      }, function (e) {
        if (!isNetworkError(e, init)) throw e;
        // Sin red: el token puede estar caducado (no se puede renovar), así que se usa el usuario de la sesión guardada;
        // si la petición sí lleva token de usuario, tiene que ser el mismo.
        var u = storedUser(), uid = u && u.id;
        if (!uid || (tokenUser && tokenUser !== uid)) { setOffline(); throw e; }
        return S.getRead(uid, key).then(function (hit) {
          if (!hit) { setOffline(); throw e; }
          setOffline(hit.at);
          var hd = { 'Content-Type': 'application/json; charset=utf-8', 'X-Nud-Offline': String(hit.at) };
          if (hit.range) hd['Content-Range'] = hit.range;
          return new Response(hit.body, { status: 200, headers: hd });
        });
      });
    };
  }

  if (global.addEventListener) {
    global.addEventListener('offline', function () { setOffline(); });
    global.addEventListener('online', function () { emit(); });   // el estado real lo confirma la siguiente petición
  }

  global.Net = { fetchFor: fetchFor, state: state, storedUser: storedUser, skipRefresh: skipRefresh, _setOnline: setOnline, _setOffline: setOffline };
})(typeof window !== 'undefined' ? window : globalThis);
