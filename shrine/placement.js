(function () {
    'use strict';
    // Only the device-specific model is fetched, and only after the Unity button is pressed.
    const url = path => new URL("shrine/" + path, document.baseURI).href;
    const root = document.createElement("section");
    root.id = "mine-placement";
    root.hidden = true;
    root.setAttribute("aria-label","神社平面放置");
    root.innerHTML = `
      <div class="mp-sheet" role="dialog" aria-modal="true" aria-labelledby="mp-title">
        <svg class="mp-mark" aria-hidden="true" viewBox="0 0 190 96" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M4 64 95 40l91 24-91 26Z" fill="#d6bc83" fill-opacity=".16"/>
          <path d="m4 69 91 24 91-24M28 64l19-5m-19 5 19 5m115-5-19-5m19 5-19 5" opacity=".65"/>
          <ellipse cx="95" cy="64" rx="31" ry="8" stroke-dasharray="3 3"/>
          <path d="M52 8q43 9 86 0l-4 7q-39 8-78 0ZM59 26h72v5H59zM71 18l-4 46h6l4-46m42 0 4 46h-6l-4-46M92 19v7h6v-7" fill="currentColor" stroke-linejoin="round"/>
        </svg>
        <div class="mp-kicker">金瓜石神社</div>
        <h2 id="mp-title">把神社放在眼前</h2>
        <p class="mp-note" aria-live="polite"></p>
        <button class="mp-start" hidden type="button">開始偵測平面</button>
        <a class="mp-native" hidden></a>
        <button class="mp-back" type="button">回到自由觀賞</button>
      </div>
      <div class="mp-space" hidden>
        <div class="mp-gestures"></div>
        <div class="mp-bar">
          <span class="mp-state" role="status"></span>
          <button class="mp-exit" type="button">返回</button>
        </div>
        <div class="mp-target" aria-hidden="true"></div>
        <div class="mp-actions">
          <div class="mp-tip"></div>
          <button class="mp-confirm" hidden type="button">放在這裡</button>
          <button class="mp-again" hidden type="button">重新放置</button>
        </div>
      </div>`;
    document.body.appendChild(root);
    const find = name => root.querySelector(".mp-"+name);
    const sheet=find('sheet'), surface=find('space'), note=find('note'), start=find('start'),
          native=find('native'), back=find('back'), gestures=find('gestures'),
          confirm=find('confirm'), again=find('again'), exit=find('exit');
    const android = /Android/i.test(navigator.userAgent);
    let task=null, busy=false, lastStatus="";
    // Do not let DOM viewer controls bubble through to the Unity input handlers.
    for (const name of ["touchstart","touchmove","touchend","touchcancel","pointerdown","pointerup","pointermove","mousedown","mouseup","click"])
        root.addEventListener(name,e=>e.stopPropagation());
    const prompts = {
        enter:["正在開啟相機","請允許瀏覽器使用擴增實境。"],
        seek:["尋找水平面","對準明亮、有紋理的桌面或地面，緩慢左右移動手機。"],
        close:["請稍微後退","把手機稍微拿遠，讓階梯和屋頂都能入鏡。"],
        ready:["已找到平面","移動手機調整位置，確認金框落在平面內。"],
        fixed:["神社已放置","移動手機環看，單指旋轉、雙指縮放。"],
        tracking:["正在定位","請緩慢移回剛才的視角。"],
        lost:["找回放置位置","請對準原來的位置，或重新放置神社。"]
    };
    function status(name) {
        if (lastStatus===name) return;
        lastStatus=name;
        find("state").textContent=prompts[name][0];
        find("tip").textContent=prompts[name][1];
        find("target").hidden=name!=="seek";
        confirm.hidden=name!=="ready";
        again.hidden=name!=="fixed" && name!=="lost";
    }
    function releaseCamera() {
        busy=true;
        const stream=window.webcamStream;
        // Stop the Imagine video loop as well as its MediaStream, like the camera switch.
        if (typeof arCamera!=="undefined" && arCamera && arCamera.stopWebcam) {
            try {arCamera.stopWebcam();} catch (_) {}
        }
        if (stream && stream.getTracks) stream.getTracks().forEach(track=>track.stop());
        else if (window.webcamStream && typeof StopWebcam==="function") StopWebcam();
    }
    function handBackCamera() {
        if (!busy) return;
        busy=false;
        if (typeof resumeMineCamera==="function") resumeMineCamera();
    }
    function dispose(t) {
        t.ctrl.abort();
        if (t.parts) for (const part of t.parts) part.bitmap.close();
        t.parts=null;
        if (t.objectUrl) URL.revokeObjectURL(t.objectUrl);
    }
    function close() {
        const t=task;
        if (!t) return;
        if (t.session) {
            if (t.exiting) return;
            t.exiting=true;
            t.session.end().catch(()=>{if (t===task) {t.session=null;close();}});
            return;
        }
        task=null;
        dispose(t);
        root.hidden=true;
        surface.hidden=true;
        native.removeAttribute("href");
        native.removeAttribute("rel");
        native.removeAttribute("aria-label");
        native.replaceChildren();
        handBackCamera();
    }
    function panel(msg) {
        surface.hidden=true;
        sheet.hidden=false;
        note.textContent=msg;
        start.hidden=native.hidden=true;
        back.textContent="回到自由觀賞";
    }
    // Native viewers cannot use the WebXR shader. Only load the matching bake
    // when Unity supplies the dusk map. WebXR always shades the original GLB.
    const nativeModel = (t, extension) =>
        url((t.sunlight instanceof Uint8Array && t.sunlight.byteLength === 896*512
            ? "shrine-dusk." : "shrine.") + extension);
    function google(t, failed) {
        panel((failed ? "網頁暫時無法使用平面偵測，可改用系統檢視器。" : "")+
              "在檢視器選擇 AR，對準桌面或地面，依畫面提示放置。結束後按返回鍵。");
        const file=encodeURIComponent(nativeModel(t,"glb"));
        const fallback=encodeURIComponent(location.href.split("#")[0]+"#shrine-view");
        native.href="intent://arvr.google.com/scene-viewer/1.0?file="+file+
            "&mode=ar_preferred&enable_vertical_placement=false&resizable=true"+
            "#Intent;scheme=https;package=com.google.android.googlequicksearchbox;"+
            "action=android.intent.action.VIEW;S.browser_fallback_url="+fallback+";end;";
        native.textContent="開啟系統檢視器";
        native.hidden=false;
    }
    async function quickLook(t) {
        // A typed blob also works when the static host serves USDZ as octet-stream.
        const load=async path=>{
            const result=await fetch(path,{signal:t.ctrl.signal});
            if (!result.ok) throw new Error("USDZ HTTP "+result.status);
            const model=await result.blob();
            const tag=new DataView(await model.slice(0,4).arrayBuffer());
            if (tag.getUint32(0,true)!==0x04034b50) throw new Error("Invalid shrine USDZ");
            return model;
        };
        const path=nativeModel(t,"usdz");
        let blob;
        try {blob=await load(path);}
        catch(e) {
            if (task!==t || t.ctrl.signal.aborted) return;
            if (path===url("shrine.usdz")) throw e;
            blob=await load(url("shrine.usdz"));
        }
        if (task!==t) return;
        t.objectUrl=URL.createObjectURL(blob.slice(0,blob.size,"model/vnd.usdz+zip"));
        panel("選擇「AR」，對準桌面或地面，緩慢移動手機。神社出現後可繞著看，按關閉回到遊戲。");
        native.rel="ar";
        native.href=t.objectUrl;
        native.setAttribute("aria-label","開啟 AR 快速查看");
        // Safari requires a direct image child in an AR link.
        const img=document.createElement("img");
        img.alt="開啟 AR 快速查看";
        img.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="270" height="48" viewBox="0 0 270 48"><text x="135" y="31" font-family="serif" font-size="18" font-weight="600" fill="#fff1cb" text-anchor="middle">開啟 AR 快速查看</text></svg>');
        native.replaceChildren(img);
        native.hidden=false;
    }
    function fail(t,err) {
        if (task!==t || t.failed) return;
        console.warn("Shrine placement unavailable",err);
        t.failed=true;
        if (t.session) {close();return;}
        handBackCamera();
        dispose(t);
        if (android) google(t,true);
        else panel("未能開啟平面放置。請確認連線及相機權限，再使用 Safari 或 Chrome 重試。也可回到遊戲繼續觀賞。");
    }
    async function open(sunlight) {
        if (task) return;
        const t=task={ctrl:new AbortController(),sunlight};
        root.hidden=false;
        panel("正在準備神社模型…");
        try {
            if (native.relList && native.relList.supports && native.relList.supports('ar')) {
                await quickLook(t);
                return;
            }
            const xr=navigator.xr;
            const ok = xr && xr.isSessionSupported && await xr.isSessionSupported("immersive-ar");
            if (task!==t) return;
            if (!ok) {
                if (android) google(t,false);
                else panel("此瀏覽器無法偵測平面。請在支援 AR 的手機以 Safari 或 Chrome 開啟遊戲，或留在自由觀賞模式。");
                return;
            }
            t.api=await import("./plane.js?v=3");
            if (task!==t) return;
            t.parts=await t.api.loadShrine(url("shrine.glb"),t.ctrl.signal);
            if (task!==t) {dispose(t);return;}
            panel("找一處明亮、有紋理的桌面或地面，預留約 55 公分。對準平面移動手機，等神社出現後再確認位置。");
            start.hidden=false;
        } catch(e) {fail(t,e);}
    }
    start.addEventListener("click",async()=>{
        const t=task;
        if (!t || !t.parts || busy) return;
        try {
            releaseCamera();
            sheet.hidden=true;
            surface.hidden=false;
            status("enter");
            const session=await navigator.xr.requestSession("immersive-ar",{
                requiredFeatures:["hit-test","dom-overlay"], optionalFeatures:["anchors"],
                domOverlay:{root:surface}
            });
            if (task!==t) {await session.end();return;}
            t.session=session;
            session.addEventListener("end",()=>{
                if (task!==t) return;
                t.session=null;
                if (t.failed && android) {dispose(t);handBackCamera();google(t,true);}
                else close();
            },{once:true});
            await t.api.runSession(session,t.parts,{surface,gestures,confirm,again,status,error:e=>fail(t,e)},t.ctrl.signal,t.sunlight);
            t.parts=null;
        } catch(e) {fail(t,e);}
    });
    native.addEventListener("click",e=>{
        if (!task || busy) {e.preventDefault();return;}
        task.native=true;
        releaseCamera();
        const t=task;
        setTimeout(()=>{if (task===t) native.hidden=true;},0);
        back.textContent="返回遊戲";
        note.textContent="觀賞結束後，請回到遊戲選擇「完成觀賞」，繼續阿山哥的故事。";
    });
    function nativeReturn() {
        if (task && task.native && task.away && !document.hidden) close();
    }
    document.addEventListener("visibilitychange",()=>{
        if (document.hidden && task && task.native) task.away=true;
        else nativeReturn();
    });
    window.addEventListener("pagehide",()=>{if(task && task.native) task.away=true;});
    window.addEventListener("pageshow",nativeReturn);
    window.addEventListener("hashchange",()=>{
        if (task && task.native && location.hash==="#shrine-view") {
            handBackCamera();
            panel("手機未能開啟系統 AR 檢視器。請回到遊戲繼續自由觀賞。");
        }
    });
    window.addEventListener("keydown",e=>{if(task && e.key==="Escape") close();});
    back.addEventListener("click",close);
    exit.addEventListener("click",close);
    window.mineShrine={open,close,get active(){return !!task;},get cameraBusy(){return busy;}};
}());
