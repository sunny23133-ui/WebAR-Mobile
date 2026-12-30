// Small renderer for the four baked primitives of shrine.glb, exported in metres, Y up.
// WebXR owns its own layer. It never changes the Unity canvas or the image tracker.
function matrix(yaw, size, p) {
    const c = Math.cos(yaw) * size, s = Math.sin(yaw) * size;
    return new Float32Array([c,0,-s,0, 0,size,0,0, s,0,c,0, p[0],p[1],p[2],1]);
}

export async function loadShrine(url, signal) {
    const response = await fetch(url, {signal});
    if (!response.ok) throw new Error("Shrine HTTP " + response.status);
    const bytes = await response.arrayBuffer();
    const v = new DataView(bytes);
    if (v.getUint32(0,true) !== 0x46546c67 || v.getUint32(8,true) !== bytes.byteLength) throw new Error("Invalid shrine");
    const len = v.getUint32(12,true);
    const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,20,len)));
    const chunk = id => {
        const item = doc.bufferViews[id];
        return new Uint8Array(bytes,28 + len + (item.byteOffset || 0),item.byteLength);
    };
    const attribute = id => chunk(doc.accessors[id].bufferView);
    return Promise.all(doc.meshes[0].primitives.map(async prim => {
        const tex = doc.materials[prim.material].pbrMetallicRoughness.baseColorTexture.index;
        const image = doc.images[doc.textures[tex].source];
        const bitmap = await createImageBitmap(new Blob([chunk(image.bufferView)], {type:image.mimeType}));
        if (signal.aborted) { bitmap.close(); throw new Error("Viewer closed"); }
        return {p:attribute(prim.attributes.POSITION), n:attribute(prim.attributes.NORMAL),
                uv:attribute(prim.attributes.TEXCOORD_0), index:attribute(prim.indices),
                count:doc.accessors[prim.indices].count, bitmap};
    }));
}

export function renderer(gl, parts, sunlight) {
    const dusk = sunlight instanceof Uint8Array && sunlight.byteLength === 896 * 512;
    const program = gl.createProgram();
    function shader(type, source) {
        const s = gl.createShader(type);
        gl.shaderSource(s, source);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        gl.attachShader(program,s);
        gl.deleteShader(s);
    }
    shader(gl.VERTEX_SHADER, `#version 300 es
        layout(location=0) in vec3 p;
        layout(location=1) in vec3 normal;
        layout(location=2) in vec2 tex;
        uniform mat4 model,view,projection;
        out vec2 uv;
        out vec3 n, localPoint;
        uniform int mode;
        uniform bool dusk;
        vec3 toShrine(vec3 v){
            return vec3(-v.x-v.z,v.y*1.41421356,v.z-v.x)*.70710678;
        }
        void main(){
            vec4 pos=view*model*vec4(p,1.);
            if(mode==4)pos.xy+=tex*length(model[0].xyz)*(1.12/71.6);
            gl_Position=projection*pos;
            uv=tex;
            localPoint=toShrine(p)*71.6+vec3(-.020,-.289,.022);
            n=dusk?toShrine(normal):mat3(model)*normal;
        }`);
    shader(gl.FRAGMENT_SHADER, `#version 300 es
        precision highp float;
        precision highp int;
        in vec2 uv;
        in vec3 n, localPoint;
        uniform sampler2D paint,heightField;
        uniform bool dusk;
        uniform int mode;
        out vec4 pixel;
        float lamp(vec3 d,vec3 n){
            float r2=dot(d,d);
            float facing=max(0.,dot(n,d)*inversesqrt(.016+r2));
            return (.34+facing)*2.58/(.81+r2*r2*.18);
        }
        void main(){
            if(mode==4){
                float r=dot(uv,uv);
                float core=exp2(-96.*r),halo=exp2(-6.8*r)*max(0.,1.-r);
                float a=clamp(core+.55*halo,0.,1.);
                pixel=vec4(mix(vec3(1.,.43,.09),vec3(1.,.91,.55),core),a);
            }else if(mode==0 || mode==1){
                vec3 normal=normalize(n);
                vec3 base=texture(paint,uv).rgb;
                vec3 color;
                if(!dusk){
                    float sun=max(0.,dot(normal,normalize(vec3(.38,1.,.57))));
                    color=base*(vec3(.80,.79,.78)+.10*normal.y+sun*vec3(.28,.265,.24));
                }else{
                    // Only the shrine sees the late light. Work in the same local
                    // frame as the Unity prefab, including the mirrored GLB axis.
                    vec3 p=localPoint;
                    float sky=clamp(.53+.47*normal.y,0.,1.);
                    float eaves=(1.-smoothstep(2.78,4.10,abs(p.z+2.60)))*(1.-smoothstep(4.7,7.3,p.y));
                    vec3 ambient=mix(vec3(.19,.118,.105),vec3(.205,.349,.665),sky)*(1.-.30*eaves);
                    float sun=max(0.,dot(normal,vec3(.803,.528,-.280)));
                    vec2 proj=(p.zx+vec2(.53,-1.52)*p.y+20.)/vec2(44.,26.);
                    vec2 offset=vec2(.78/896.,.78/512.);
                    vec4 depth=vec4(texture(heightField,proj+offset).r,texture(heightField,proj-offset).r,
                                    texture(heightField,proj+vec2(offset.x,-offset.y)).r,
                                    texture(heightField,proj-vec2(offset.x,-offset.y)).r);
                    float lit=1.-dot(smoothstep(.08,.225,depth*11.-p.y),vec4(.25));
                    vec3 light=ambient+lit*(1.57*sun+.063+.12*max(normal.y,0.))*vec3(1.,.54,.229);
                    vec3 a=p.z< -4.6 ? vec3(-2.285,4.679,-11.841):
                           (p.z<9.5 ? vec3(-2.285,3.802,2.570):vec3(-1.356,2.338,16.048));
                    vec3 b=p.z<9.5 ? vec3(2.282,a.yz):vec3(2.562,1.699,17.591);
                    vec3 door=vec3(0.,5.27,-13.78)-p;
                    float pool=lamp(a-p,normal)+lamp(b-p,normal)+1.56*exp2(-.41*dot(door,door));
                    vec3 linear=pow(base,vec3(2.2))*(light+pool*vec3(1.,.399,.092));
                    float nearLamp=min(dot(a-p,a-p),dot(b-p,b-p));
                    linear+=vec3(.27,.073,.014)*exp2(-5.2*nearLamp);
                    color=pow(linear/(1.+.29*linear),vec3(1./2.2));
                }
                // Keep the gold placement outline, without tinting the dusk materials.
                if(mode==1 && !dusk) color=mix(color,vec3(.98,.80,.40),.12);
                pixel=vec4(color,1.);
            }else{
                vec2 d=abs(uv-.5)*vec2(.60,.22)-vec2(.276,.085);
                float edge=length(max(d,0.))+min(max(d.x,d.y),0.);
                float a=.38*(1.-smoothstep(-.026,.003,edge));
                if(mode==3 && abs(edge)<.0026){
                    pixel=vec4(1.,.83,.38,1.);
                }else pixel=vec4(.09,.055,.02,a);
            }
        }`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const loc = name => gl.getUniformLocation(program,name);
    const model = loc("model"),view = loc("view"),projection = loc("projection"),mode = loc("mode");
    const bind = (target,data) => {
        const buffer = gl.createBuffer();
        gl.bindBuffer(target,buffer);
        gl.bufferData(target,data,gl.STATIC_DRAW);
    };
    function attr(num,cols,data) {
        bind(gl.ARRAY_BUFFER,data);
        gl.vertexAttribPointer(num,cols,gl.FLOAT,false,0,0);
        gl.enableVertexAttribArray(num);
    }
    gl.uniform1i(loc('dusk'),dusk?1:0);
    gl.uniform1i(loc('heightField'),1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,dusk?896:1,dusk?512:1,0,gl.RED,gl.UNSIGNED_BYTE,dusk?sunlight:new Uint8Array([0]));
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    let flames;
    if(dusk){
        const positions=[],coords=[];
        for(const [x,y,z] of [[-2.285,4.679,-11.841],[2.282,4.679,-11.841],
            [-2.285,3.802,2.570],[2.282,3.802,2.570],[-1.356,2.338,16.048],[2.562,1.699,17.591]]){
            const u=-(x+.020)/71.6,w=(z-.022)/71.6;
            for(const [s,t] of [[-1,-1],[1,-1],[-1,1],[-1,1],[1,-1],[1,1]]){
                positions.push((u-w)*Math.SQRT1_2,(y+.289)/71.6,(u+w)*Math.SQRT1_2);
                coords.push(s,t);
            }
        }
        flames=gl.createVertexArray();
        gl.bindVertexArray(flames);
        attr(0,3,new Float32Array(positions));
        attr(2,2,new Float32Array(coords));
    }
    const objects = parts.map(part => {
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        attr(0,3,part.p); attr(1,3,part.n); attr(2,2,part.uv);
        bind(gl.ELEMENT_ARRAY_BUFFER,part.index);
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D,texture);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,part.bitmap);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
        return {vao,texture,count:part.count};
    });
    const base = gl.createVertexArray();
    gl.bindVertexArray(base);
    attr(0,3,new Float32Array([-.30,0,-.11, .30,0,-.11, -.30,0,.11, .30,0,.11]));
    attr(2,2,new Float32Array([0,0, 1,0, 0,1, 1,1]));
    gl.enable(gl.DEPTH_TEST);
    gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    return function draw(camera, viewport, position, yaw, scale, preview) {
        gl.viewport(viewport.x,viewport.y,viewport.width,viewport.height);
        gl.uniformMatrix4fv(projection,false,camera.projectionMatrix);
        gl.uniformMatrix4fv(view,false,camera.transform.inverse.matrix);
        gl.uniform1i(mode,preview ? 3 : 2);
        gl.uniformMatrix4fv(model,false,matrix(yaw + Math.PI*.25,scale,position));
        gl.enable(gl.BLEND);
        gl.depthMask(false);
        gl.bindVertexArray(base);
        gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.uniform1i(mode,preview ? 1 : 0);
        gl.uniformMatrix4fv(model,false,matrix(yaw,scale,position));
        for (const item of objects) {
            gl.bindVertexArray(item.vao);
            gl.bindTexture(gl.TEXTURE_2D,item.texture);
            gl.drawElements(gl.TRIANGLES,item.count,gl.UNSIGNED_INT,0);
        }
        if(flames){
            gl.uniform1i(mode,4);
            gl.enable(gl.BLEND);
            gl.depthMask(false);
            gl.bindVertexArray(flames);
            gl.drawArrays(gl.TRIANGLES,0,36);
            gl.depthMask(true);
            gl.disable(gl.BLEND);
        }
    };
}


// Keep the footprint and roof clear of the HUD on narrow or close-up cameras.
// Only the PREVIEW is fitted. Walking closer after confirmation must enlarge the shrine.
export function previewScale(views, point, yaw) {
    const c = Math.cos(yaw + Math.PI/4), s = Math.sin(yaw + Math.PI/4);
    let scale = 1;
    for (const camera of views) {
        const v = camera.transform.inverse.matrix, p = camera.projectionMatrix;
        const project = (x,y,z) => {
            const a=v[0]*x+v[4]*y+v[8]*z+v[12], b=v[1]*x+v[5]*y+v[9]*z+v[13], d=v[2]*x+v[6]*y+v[10]*z+v[14];
            const u=p[0]*a+p[4]*b+p[8]*d+p[12], h=p[1]*a+p[5]*b+p[9]*d+p[13], w=p[3]*a+p[7]*b+p[11]*d+p[15];
            return [.88*w-u, .88*w+u, .74*w-h, .52*w+h, w-.03];
        };
        const center = project(...point);
        for (const x of [-.28,.28]) for (const z of [-.09,.09]) for (const y of [0,.155]) {
            const corner = project(point[0]+c*x+s*z,point[1]+y,point[2]-s*x+c*z);
            for (let i=0;i<5;i++) {
                if (center[i]<=0) return 0;
                if (corner[i]<0) scale=Math.min(scale,center[i]/(center[i]-corner[i]));
            }
        }
    }
    return scale;
}

// Horizontal hit points are expressed in the session's local (gravity-aligned) space.
// A stationary anchor is created from the original hit, never from the reticle after placement.
export function horizontalHit(hits, space, eye) {
    for (const hit of hits) {
        const pose = hit.getPose(space);
        if (!pose) continue;
        const m = pose.transform.matrix;
        const dist = Math.hypot(eye[12]-m[12],eye[13]-m[13],eye[14]-m[14]);
        if (m[5] >= .965 && eye[13]-m[13] > .045 && dist > .19 && dist < 5)
            return {hit, point:[m[12],m[13],m[14]]};
    }
    return null;
}
export class Placement {
    constructor() { this.epoch = 0; this.reset(); }
    reset() {
        ++this.epoch;
        if (this.anchor) {try {this.anchor.delete();} catch (_) {}}
        this.anchor = null;
        this.placed = false;
        this.yaw = 0;
        this.scale = 1;
        this.touches = new Map();
        this.lost();
    }
    lost() {
        this.requested = false;
        this.stable = false;
        this.samples = 0;
        if (!this.placed) this.point = null;
    }
    update(time, eye, result) {
        if (this.placed) return;
        if (!result) { this.lost(); return; }
        const p = result.point;
        if (!this.point || time-this.last > 220 || Math.hypot(...p.map((v,i)=>v-this.point[i])) > .045) {
            this.lost();
            this.point = p.slice();
            this.start = time;
        }
        this.last = time;
        this.samples++;
        this.point = p.map((v,i)=>this.point[i]*.50 + v*.50);
        this.yaw = Math.atan2(eye[8],eye[10]);
        this.stable = this.samples >= 5 && time-this.start >= 130;
        if (this.stable && this.requested) {
            this.requested = false;
            this.placed = true;
            this.point = p.slice();
            const epoch = this.epoch;
            if (result.hit.createAnchor) {
                try {
                    result.hit.createAnchor().then(anchor=>{
                        if (epoch !== this.epoch) anchor.delete();
                        else this.anchor = anchor;
                    }).catch(()=>{}); // local coordinates still work on devices without anchors
                } catch (_) {}
            }
        }
    }
    confirm() { if (!this.placed && this.stable) this.requested = true; }
    move(id, x, y, width) {
        if (!this.placed || !this.touches.has(id)) return;
        const delta = x-this.touches.get(id)[0];
        const distance = () => {
            const [a,b] = this.touches.values();
            return Math.hypot(a[0]-b[0],a[1]-b[1]);
        };
        const old = this.touches.size===2 ? distance() : 0;
        this.touches.set(id,[x,y]);
        if (this.touches.size===1) this.yaw += delta*3.5/Math.max(width,1);
        else if (old>12 && distance()>12) this.scale = Math.max(.25,Math.min(3,this.scale*distance()/old));
    }
}

// Called immediately from a user gesture. The caller hands back the camera on every exit.
export async function runSession(session, parts, ui, signal, sunlight) {
    const stage = new Placement();
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2',{alpha:true,antialias:true,xrCompatible:true,depth:true});
    if (!gl || !session.domOverlayState) throw new Error("Missing AR layer");
    let source,space;
    const tracked = [];
    const listen = (target,event,fn) => {
        target.addEventListener(event,fn);
        tracked.push(()=>target.removeEventListener(event,fn));
    };
    const dispose = () => {
        tracked.splice(0).forEach(remove=>remove());
        if (source) {try {source.cancel();} catch (_) {}}
        stage.reset();
        const ext = gl.getExtension("WEBGL_lose_context");
        if (ext) ext.loseContext();
    };
    listen(session,'end',dispose);
    await gl.makeXRCompatible();
    if (signal.aborted) return;
    const layer = new XRWebGLLayer(session,gl,{alpha:true,depth:true,framebufferScaleFactor:.9});
    session.updateRenderState({baseLayer:layer,depthNear:.02,depthFar:30});
    const viewer = await session.requestReferenceSpace("viewer");
    space = await session.requestReferenceSpace("local");
    if (signal.aborted) return;
    source = await session.requestHitTestSource({space:viewer,entityTypes:["plane"]});
    if (signal.aborted) {source.cancel(); return;}
    const draw = renderer(gl,parts,sunlight);
    for (const obj of parts) obj.bitmap.close();
    parts = null;
    const show = state => ui.status(state);
    const reset = () => {stage.reset();show('seek');};
    const confirm = () => stage.confirm();
    listen(space,"reset",()=>{ if (!stage.anchor) reset(); });
    listen(session,"select",confirm);
    listen(session,"visibilitychange",()=>{stage.touches.clear();stage.lost();});
    listen(ui.surface,"beforexrselect",e=>e.preventDefault());
    listen(ui.confirm,"click",confirm);
    listen(ui.again,"click",reset);
    listen(ui.gestures,"pointerdown",e=>{
        if (!stage.placed || stage.touches.size>=2) return;
        ui.gestures.setPointerCapture(e.pointerId);
        stage.touches.set(e.pointerId,[e.clientX,e.clientY]);
    });
    listen(ui.gestures,"pointermove",e=>stage.move(e.pointerId,e.clientX,e.clientY,ui.gestures.clientWidth));
    for (const event of ["pointerup","pointercancel","lostpointercapture"])
        listen(ui.gestures,event,e=>stage.touches.delete(e.pointerId));
    listen(canvas,"webglcontextlost",()=>ui.error(new Error('AR context lost')));
    gl.clearColor(0,0,0,0);
    reset();
    function frame(time,xr) {
        if (signal.aborted) return;
        try {
            session.requestAnimationFrame(frame);
            gl.bindFramebuffer(gl.FRAMEBUFFER,layer.framebuffer);
            gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
            const camera = xr.getViewerPose(space);
            if (!camera || session.visibilityState!=="visible") {
                stage.lost();
                show("tracking");
                return;
            }
            if (!stage.placed) {
                const eye = camera.transform.matrix;
                const hits = xr.getHitTestResults(source);
                const candidate = horizontalHit(hits,space,eye);
                if (candidate) {
                    const scale=previewScale(camera.views,candidate.point,Math.atan2(eye[8],eye[10]));
                    if (scale<.25) {stage.lost();show("close");return;}
                    stage.scale=scale;
                }
                stage.update(time,eye,candidate);
                if (!stage.stable) {show("seek"); return;}
            }
            if (stage.anchor) {
                if (xr.trackedAnchors && !xr.trackedAnchors.has(stage.anchor)) {show("lost");return;}
                const pose = xr.getPose(stage.anchor.anchorSpace,space);
                if (!pose) {show("lost");return;}
                const m = pose.transform.matrix;
                stage.point = [m[12],m[13],m[14]];
            }
            show(stage.placed ? "fixed" : "ready");
            for (const v of camera.views)
                draw(v,layer.getViewport(v),stage.point,stage.yaw,stage.scale,!stage.placed);
        } catch (e) {ui.error(e);}
    }
    session.requestAnimationFrame(frame);
}

