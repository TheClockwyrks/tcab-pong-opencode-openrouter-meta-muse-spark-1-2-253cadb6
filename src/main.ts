/* Carom — neon paddle duel */
type Screen = "title" | "howto" | "countdown" | "playing" | "paused" | "matchover";
type Mode = "solo" | "versus";

const W = 1280, H = 720;
const DT = 1/120;
const PADDLE_W = 16, PADDLE_H = 110, PADDLE_HALF = 55;
const PADDLE_SPEED = 720, AI_SPEED = 560;
const PADDLE_LEFT_X = 48, PADDLE_RIGHT_X = 1216; // inclusive left edge; occupies [48,64] etc
const BALL_R = 11;
const SERVE_SPEED = 520, SPEED_MULT = 1.04, SPEED_CAP = 980;
const OBST = [
  { cx: 490, cy: 220, hw:10, hh:70 },
  { cx: 790, cy: 500, hw:10, hh:70 },
];

// --- seeded RNG (mulberry32) ---
let rngSeed = 12345;
function mulberry32(a:number){ return function(){ let t=a+=0x6D2B79F5; t=Math.imul(t^(t>>>15),t|1); t^=t+Math.imul(t^(t>>>7),t|61); return ((t^(t>>>14))>>>0)/4294967296; }; }
let rng = mulberry32(rngSeed);
function setSeed(s:number){ rngSeed = s>>>0; rng = mulberry32(rngSeed); }
function randRange(a:number,b:number){ return a + rng()*(b-a); }

// --- state ---
interface PaddleState { cy:number; vy:number }
interface BallState { x:number; y:number; vx:number; vy:number; spin:number; held:boolean }
let screen: Screen = "title";
let mode: Mode = "solo";
let scoreP1 = 0, scoreP2 = 0;
let winner: "left"|"right"|null = null;
let muted = false;
let paddles: { left:PaddleState; right:PaddleState } = { left:{cy:360,vy:0}, right:{cy:360,vy:0} };
let ball: BallState = { x:640,y:360,vx:0,vy:0,spin:0,held:true };
let simTime = 0;
let countdown = 0;
let autoStep = true;
let menuSel = 0; // 0 solo 1 versus 2 howto
let pauseSel = 0; // 0 resume 1 restart 2 quit
let overSel = 0; // 0 again 1 menu
let aiEnabled = false; // true in solo normal, but driver mode overrides unless setAiControl
let driverControl = false; // when any setPaddle/setBall called, paddles follow driver vy
let driverLeftVy = 0, driverRightVy = 0;
let aiControl = false; // via setAiControl(true) in solo
let aiTargetY = 360;
let ballHistory: {x:number,y:number}[] = [];
let debugOverlay = false;
let keys = new Map<string,boolean>();
let lastServeToward: "left"|"right" = "left";

// trail stores last ~0.13s of positions
type TrailPt = {x:number,y:number,t:number};
let trail: TrailPt[] = [];

// --- helpers ---
function clamp(v:number,a:number,b:number){ return Math.max(a,Math.min(b,v)); }

function ballSpeed(){ return Math.hypot(ball.vx,ball.vy); }

function resetBallHold(){
  ball.x=640; ball.y=360; ball.vx=0; ball.vy=0; ball.spin=0; ball.held=true;
  countdown=1.0;
  screen="countdown";
  trail=[];
  ballHistory=[];
}

function serveBall(){
  // toward receiver: if first serve of match, toward left. else toward who was scored on.
  // lastServeToward tracks who next serve goes to; initially left.
  // After a point, caller sets lastServeToward appropriately. Here we just serve toward lastServeToward.
  let dir = lastServeToward==="left" ? -1 : 1;
  let angDeg = randRange(-30,30);
  if(Math.abs(angDeg)<5) angDeg = angDeg>=0 ? 5 : -5;
  // if rng gives 0 exactly edge case not needed
  let ang = angDeg*Math.PI/180;
  let sp = SERVE_SPEED;
  ball.vx = dir*sp*Math.cos(ang);
  ball.vy = sp*Math.sin(ang);
  ball.held=false;
  ball.spin=0;
  screen="playing";
}

function checkWin(){
  if(scoreP1>=11 || scoreP2>=11){
    let diff = Math.abs(scoreP1-scoreP2);
    if(diff>=2){ return true; }
  }
  return false;
}

function scorePoint(side:"left"|"right"){
  if(side==="left") scoreP1++; else scoreP2++;
  if(checkWin()){
    winner = scoreP1>scoreP2 ? "left":"right";
    screen="matchover";
    overSel=0;
    playSound("score");
  } else {
    // serve toward who was scored on => if left scored, right was scored on => serve right
    lastServeToward = side==="left" ? "right" : "left";
    resetBallHold();
    playSound("score");
  }
}

// --- collision helpers ---
function circleRectCollide(cx:number,cy:number,r:number, rx:number,ry:number,rw:number,rh:number){
  // rect centered at (rx,ry) half rw rh
  let dx = clamp(cx, rx-rw, rx+rw);
  // Actually rect defined by center ± hw,hh -> we need closest point
  let closestX = clamp(cx, rx-rw, rx+rw);
  let closestY = clamp(cy, ry-rh, ry+rh);
  let ddx = cx-closestX, ddy=cy-closestY;
  return ddx*ddx+ddy*ddy <= r*r;
}

function resolveObstacles(){
  for(const o of OBST){
    let hw=o.hw, hh=o.hh, cx=o.cx, cy=o.cy;
    let left=cx-hw, right=cx+hw, top=cy-hh, bottom=cy+hh;
    // closest point
    let closestX = clamp(ball.x, left, right);
    let closestY = clamp(ball.y, top, bottom);
    let dx=ball.x-closestX, dy=ball.y-closestY;
    let dist2=dx*dx+dy*dy;
    if(dist2 > BALL_R*BALL_R) continue;
    // determine face: if closest point is on vertical side vs horizontal
    // Use previous position to infer? Simpler: compare overlap depths
    // Compute overlap amounts
    let overlapLeft = (ball.x + BALL_R) - left;
    let overlapRight = right - (ball.x - BALL_R);
    let overlapTop = (ball.y + BALL_R) - top;
    let overlapBottom = bottom - (ball.y - BALL_R);
    // pick smallest overlap to decide normal
    // Also handle corner case: if inside wholly
    let minOverlap = Math.min(overlapLeft, overlapRight, overlapTop, overlapBottom);
    if(minOverlap===overlapLeft || minOverlap===overlapRight){
      ball.vx *= -1;
      // push out
      if(minOverlap===overlapLeft) ball.x = left - BALL_R - 0.1;
      else ball.x = right + BALL_R + 0.1;
    } else {
      ball.vy *= -1;
      if(minOverlap===overlapTop) ball.y = top - BALL_R -0.1;
      else ball.y = bottom + BALL_R +0.1;
    }
    playSound("wall");
  }
}

function resolvePaddle(which:"left"|"right"){
  let p = which==="left" ? paddles.left : paddles.right;
  let rx = which==="left" ? PADDLE_LEFT_X+PADDLE_W/2 : PADDLE_RIGHT_X+PADDLE_W/2;
  let hw = PADDLE_W/2, hh = PADDLE_H/2;
  // quick AABB broad with circle
  if(Math.abs(ball.x-rx) > hw+BALL_R) return false;
  if(Math.abs(ball.y-p.cy) > hh+BALL_R) return false;
  if(!circleRectCollide(ball.x,ball.y,BALL_R, rx,p.cy,hw,hh)) return false;

  // reflect according to spec
  let offset = (ball.y - p.cy)/55;
  offset = clamp(offset,-1,1);
  let theta = offset*55*Math.PI/180;
  let curSpeed = ballSpeed();
  let newSpeed = Math.min(curSpeed*SPEED_MULT, SPEED_CAP);
  // if curSpeed ~0 (held?) use serve speed? but paddle hit only when moving
  if(newSpeed<1) newSpeed = SERVE_SPEED;
  // direction toward opponent
  let dir = which==="left" ? 1 : -1;
  ball.vx = dir*newSpeed*Math.cos(theta);
  ball.vy = newSpeed*Math.sin(theta);
  // spin
  ball.spin += p.vy * 0.85;
  ball.spin = clamp(ball.spin,-900,900);
  // push out
  if(which==="left") ball.x = PADDLE_LEFT_X+PADDLE_W + BALL_R + 0.1;
  else ball.x = PADDLE_RIGHT_X - BALL_R -0.1;
  playSound("paddle");
  return true;
}

// --- physics step ---
function doPhysicsStep(){
  if(screen!=="playing" && screen!=="countdown") return;
  // update paddles first so velocity/position are current for collision spin
  updatePaddles(DT);
  if(screen==="countdown"){
    countdown -= DT;
    simTime += DT;
    trail.push({x:ball.x,y:ball.y,t:simTime});
    while(trail.length && simTime - trail[0].t > 0.13) trail.shift();
    if(countdown<=0){
      serveBall();
    }
    return;
  }
  // playing
  // spin acceleration
  let sp = ballSpeed();
  if(sp>1e-6 && Math.abs(ball.spin)>1e-6){
    // perp = (-vy/sp, vx/sp)
    let ax = -ball.spin * ball.vy / sp;
    let ay =  ball.spin * ball.vx / sp;
    ball.vx += ax*DT;
    ball.vy += ay*DT;
    // renormalize to keep speed? Spec says spin acceleration curves path, magnitude |spin|
    // We already added accel, speed will change slightly - but spec says spin decays and speed only via paddle. Should we preserve speed? No, acceleration will change speed slightly; but we can renormalize? Actually lateral acceleration perpendicular shouldn't change speed magnitude if continuous, but discrete integration will cause slight drift. Accept.
  }
  // spin decay
  ball.spin *= Math.pow(0.5, DT/0.8);

  // advance
  ball.vx = clamp(ball.vx, -SPEED_CAP, SPEED_CAP);
  ball.vy = clamp(ball.vy, -SPEED_CAP, SPEED_CAP);
  ball.x += ball.vx*DT;
  ball.y += ball.vy*DT;

  // wall
  if(ball.y - BALL_R < 0){ ball.y = BALL_R; ball.vy*=-1; playSound("wall"); }
  if(ball.y + BALL_R > H){ ball.y = H - BALL_R; ball.vy*=-1; playSound("wall"); }

  // obstacles
  resolveObstacles();
  // paddles
  // Only handle one paddle collision per step prioritizing closer? Check both.
  // Need to avoid double hits.
  let hitLeft = resolvePaddle("left");
  if(!hitLeft) resolvePaddle("right");

  // goals
  if(ball.x < -BALL_R){ // passed left -> p2 scores
    scorePoint("right");
    return;
  }
  if(ball.x > W + BALL_R){
    scorePoint("left");
    return;
  }

  // trail t
  simTime += DT;
  trail.push({x:ball.x,y:ball.y,t:simTime});
  while(trail.length && simTime - trail[0].t > 0.13) trail.shift();
}

function updatePaddles(dt:number){
  if(driverControl){
    // driver velocities persist
    paddles.left.vy = driverLeftVy;
    paddles.right.vy = driverRightVy;
    // if aiControl enabled in solo, right paddle overridden by AI regardless of driver
    if(mode==="solo" && aiControl){
      // AI drives right paddle
      aiStep(dt);
    } else {
      // move driver paddles
      paddles.left.cy = clamp(paddles.left.cy + paddles.left.vy*dt, 55, 665);
      paddles.right.cy = clamp(paddles.right.cy + paddles.right.vy*dt, 55, 665);
    }
    // left still driver if aiControl, need also move left driver
    if(mode==="solo" && aiControl){
      paddles.left.cy = clamp(paddles.left.cy + paddles.left.vy*dt, 55, 665);
    }
    return;
  }
  // normal control: keys -> paddles
  // determine desired vy per paddle based on mode
  let leftVy=0, rightVy=0;
  if(mode==="solo"){
    // left human via W/S or Up/Down (spec solo: W/S or Up/Down moves left)
    let up = keys.get("KeyW")||keys.get("ArrowUp");
    let down = keys.get("KeyS")||keys.get("ArrowDown");
    if(up && !down) leftVy = -PADDLE_SPEED;
    else if(down && !up) leftVy = PADDLE_SPEED;
    paddles.left.vy = leftVy;
    paddles.left.cy = clamp(paddles.left.cy + leftVy*dt,55,665);
    // right AI
    aiStep(dt);
  } else {
    // versus
    let wUp = keys.get("KeyW"), wDown=keys.get("KeyS");
    if(wUp && !wDown) leftVy=-PADDLE_SPEED; else if(wDown&&!wUp) leftVy=PADDLE_SPEED;
    let rUp = keys.get("ArrowUp"), rDown=keys.get("ArrowDown");
    if(rUp && !rDown) rightVy=-PADDLE_SPEED; else if(rDown&&!rUp) rightVy=PADDLE_SPEED;
    paddles.left.vy=leftVy; paddles.right.vy=rightVy;
    paddles.left.cy=clamp(paddles.left.cy+leftVy*dt,55,665);
    paddles.right.cy=clamp(paddles.right.cy+rightVy*dt,55,665);
  }
}

// AI logic
let aiDelayQueue: number[] = []; // queue of target y values delayed by 0.12s -> ~14 ticks
function aiStep(dt:number){
  let target:number;
  // if ball moving toward AI (vx>0)
  if(ball.vx>0){
    // simple: track ball y with imperfect spin account: target = ball.y
    // delay 0.12s simulated via moving slowly? Spec says reacting with delay ~0.12s.
    // We'll implement by chasing ball.y with a lag: keep queue
    // push current ball y; keep length = delay/dt
    aiDelayQueue.push(ball.y);
    let need = Math.round(0.12/DT); // 14
    while(aiDelayQueue.length>need) aiDelayQueue.shift();
    let delayedY = aiDelayQueue.length===need ? aiDelayQueue[0] : ball.y;
    // imperfect spin: add small error proportional to spin
    let error = ball.spin*0.02; // small offset, makes curve beat AI
    target = delayedY + error;
  } else {
    // easing to center
    target = 360;
    // clear delay queue while ball away?
    // keep but not needed
  }
  let diff = target - paddles.right.cy;
  if(Math.abs(diff) < 10) { paddles.right.vy=0; return; }
  let dir = diff>0 ? 1 : -1;
  let vy = dir*AI_SPEED;
  // don't overshoot
  let move = vy*dt;
  if(Math.abs(move) > Math.abs(diff)) {
    paddles.right.cy = target;
    paddles.right.vy = 0;
  } else {
    paddles.right.cy = clamp(paddles.right.cy + move,55,665);
    paddles.right.vy = vy;
  }
}

// --- manual stepping control ---
function stepTicks(n:number){
  if(!Number.isInteger(n) || n<0) throw new Error("step ticks must be non-negative integer");
  for(let i=0;i<n;i++) doPhysicsStep();
}

// --- canvas & render ---
const canvas = document.getElementById("c") as HTMLCanvasElement;
const ctx = canvas.getContext("2d")!;

function resize(){
  let winW = window.innerWidth, winH = window.innerHeight;
  let sc = Math.min(winW/W, winH/H);
  canvas.style.width = (W*sc)+"px";
  canvas.style.height = (H*sc)+"px";
}
window.addEventListener("resize", resize);
resize();

function render(){
  // background
  ctx.fillStyle="#0b0e14";
  ctx.fillRect(0,0,W,H);
  // net dashed
  ctx.save();
  ctx.strokeStyle="#243044";
  ctx.setLineDash([12,12]);
  ctx.lineWidth=2;
  ctx.beginPath(); ctx.moveTo(640,0); ctx.lineTo(640,H); ctx.stroke();
  ctx.restore();

  // obstacles with glow
  for(const o of OBST){
    ctx.save();
    ctx.shadowColor="#ffb454";
    ctx.shadowBlur=18;
    ctx.fillStyle="#ffb454";
    const x=o.cx-o.hw, y=o.cy-o.hh, w=o.hw*2, h=o.hh*2, r=8;
    // rounded rect
    ctx.beginPath();
    // @ts-ignore roundRect polyfill
    if(ctx.roundRect) { (ctx as any).roundRect(x,y,w,h,r); ctx.fill(); }
    else {
      ctx.fillRect(x,y,w,h);
    }
    ctx.shadowBlur=0;
    ctx.fillStyle="#ffb454";
    if(ctx.roundRect) { (ctx as any).roundRect(x,y,w,h,r); ctx.fill(); }
    ctx.restore();
  }

  // trail - smooth comet taper
  if(trail.length>1){
    // draw gradient trail as polyline with varying alpha/width
    // Use line width taper: widest near ball
    for(let i=0;i<trail.length-1;i++){
      let a = i / (trail.length-1); // 0 oldest -> 1 newest
      // alpha tapers 0 -> 0.9, width tapers 2 -> 14?
      let alpha = Math.pow(a, 0.8)*0.7;
      let wline = 2 + a* (BALL_R*1.4);
      ctx.strokeStyle=`rgba(242,245,247,${alpha})`;
      ctx.lineWidth=wline;
      ctx.lineCap="round";
      ctx.beginPath();
      ctx.moveTo(trail[i].x, trail[i].y);
      ctx.lineTo(trail[i+1].x, trail[i+1].y);
      ctx.stroke();
    }
  }

  // paddles glow
  function drawPaddle(x:number,cy:number,color:string){
    ctx.save();
    ctx.shadowColor=color; ctx.shadowBlur=16;
    ctx.fillStyle=color;
    let px=x, py=cy-PADDLE_H/2, pw=PADDLE_W, ph=PADDLE_H, r=6;
    ctx.beginPath();
    if(ctx.roundRect) { (ctx as any).roundRect(px,py,pw,ph,r); ctx.fill(); }
    else ctx.fillRect(px,py,pw,ph);
    ctx.shadowBlur=0;
    ctx.fillStyle=color;
    if(ctx.roundRect) { (ctx as any).roundRect(px,py,pw,ph,r); ctx.fill(); }
    ctx.restore();
  }
  drawPaddle(PADDLE_LEFT_X, paddles.left.cy, "#3ae7c4");
  drawPaddle(PADDLE_RIGHT_X, paddles.right.cy, "#ff5c8a");

  // ball glow
  ctx.save();
  ctx.shadowColor="#f2f5f7"; ctx.shadowBlur=18;
  ctx.fillStyle="#f2f5f7";
  ctx.beginPath(); ctx.arc(ball.x,ball.y,BALL_R,0,Math.PI*2); ctx.fill();
  ctx.shadowBlur=0;
  ctx.fillStyle="#f2f5f7";
  ctx.beginPath(); ctx.arc(ball.x,ball.y,BALL_R,0,Math.PI*2); ctx.fill();
  // inner highlight
  ctx.fillStyle="rgba(255,255,255,0.9)";
  ctx.beginPath(); ctx.arc(ball.x-3,ball.y-3,3,0,Math.PI*2); ctx.fill();
  ctx.restore();

  // HUD scores
  ctx.fillStyle="#e6edf3";
  ctx.font="76px monospace";
  ctx.textAlign="center"; ctx.textBaseline="top";
  ctx.fillText(String(scoreP1),520,40);
  ctx.fillText(String(scoreP2),760,40);
  // mode label
  ctx.fillStyle="#8a94a6";
  ctx.font="16px monospace";
  ctx.textAlign="left";
  if(screen==="playing"||screen==="countdown"||screen==="paused"){
    ctx.fillText(mode==="solo"?"SOLO":"VERSUS",24,24);
  }
  // countdown number
  if(screen==="countdown"){
    ctx.fillStyle="#e6edf3";
    ctx.font="bold 96px monospace";
    ctx.textAlign="center"; ctx.textBaseline="middle";
    let tleft = Math.ceil(countdown);
    if(tleft<1) tleft=1;
    ctx.fillText(String(tleft),640,360);
  }

  // overlays for screens
  if(screen==="title"){
    // dim field behind? draw overlay
    ctx.fillStyle="rgba(11,14,20,0.72)";
    ctx.fillRect(0,0,W,H);
    ctx.fillStyle="#e6edf3";
    ctx.font="bold 92px monospace";
    ctx.textAlign="center"; ctx.textBaseline="top";
    ctx.fillText("CAROM",640,120);
    ctx.fillStyle="#8a94a6";
    ctx.font="18px monospace";
    ctx.fillText("NEON PADDLE DUEL",640,215);
    let items=["SOLO","VERSUS","HOW TO PLAY"];
    for(let i=0;i<items.length;i++){
      let sel=i===menuSel;
      ctx.fillStyle= sel?"#3ae7c4":"#e6edf3";
      ctx.font= sel?"bold 28px monospace":"22px monospace";
      ctx.textAlign="center"; ctx.textBaseline="middle";
      let y=320+i*56;
      if(sel){
        ctx.fillText("> "+items[i]+" <",640,y);
        ctx.strokeStyle="#3ae7c4"; ctx.lineWidth=1;
        ctx.strokeRect(480,y-22,320,44);
      } else ctx.fillText(items[i],640,y);
    }
    ctx.fillStyle="#8a94a6";
    ctx.font="12px monospace";
    ctx.fillText("ARROWS/W/S + ENTER  •  M MUTE  •  ` DEBUG",640,620);
  } else if(screen==="howto"){
    ctx.fillStyle="rgba(11,14,20,0.92)";
    ctx.fillRect(0,0,W,H);
    ctx.fillStyle="#e6edf3";
    ctx.font="bold 44px monospace"; ctx.textAlign="center";
    ctx.fillText("HOW TO PLAY",640,90);
    ctx.fillStyle="#e6edf3";
    ctx.font="16px monospace"; ctx.textAlign="left";
    let lines=[
      "FIRST TO 11 — WIN BY 2.  10-10 GOES TO DEUCE.",
      "",
      "SOLO:   W / S  or  UP / DOWN  to move.  AI on right.",
      "VERSUS: W / S moves LEFT  •  UP / DOWN moves RIGHT.",
      "P / ESC pauses.  M mutes.",
      "",
      "SPIN: swipe the paddle as you hit the ball to curve",
      "its flight.  Moving up curves one way, down the other.",
      "Use spin to bend around the two orange obstacles.",
      "",
      "OBSTACLES at (490,220) and (790,500) — bank your shots!",
    ];
    let yy=170;
    for(let l of lines){ ctx.fillText(l,320,yy); yy+=26; }
    ctx.fillStyle="#3ae7c4"; ctx.textAlign="center"; ctx.font="18px monospace";
    let selHow=true;
    if(selHow) ctx.fillText("> BACK <",640,610);
  } else if(screen==="paused"){
    ctx.fillStyle="rgba(11,14,20,0.62)";
    ctx.fillRect(0,0,W,H);
    ctx.fillStyle="#e6edf3"; ctx.font="bold 48px monospace"; ctx.textAlign="center";
    ctx.fillText("PAUSED",640,220);
    let items=["RESUME","RESTART","QUIT TO MENU"];
    for(let i=0;i<items.length;i++){
      let sel=i===pauseSel;
      ctx.fillStyle= sel?"#3ae7c4":"#e6edf3";
      ctx.font= sel?"bold 24px monospace":"20px monospace";
      ctx.fillText((sel?"> ":"")+items[i]+(sel?" <":""),640,320+i*48);
    }
  } else if(screen==="matchover"){
    ctx.fillStyle="rgba(11,14,20,0.78)";
    ctx.fillRect(0,0,W,H);
    ctx.fillStyle="#e6edf3"; ctx.font="bold 48px monospace"; ctx.textAlign="center";
    let winText = winner==="left" ? "PLAYER ONE WINS" : (mode==="solo" ? (winner==="right"?"AI WINS":"PLAYER TWO WINS") : "PLAYER TWO WINS");
    // in solo right is AI
    if(mode==="solo" && winner==="right") winText="AI WINS";
    else if(mode==="solo" && winner==="left") winText="YOU WIN";
    ctx.fillText(winText,640,220);
    ctx.font="28px monospace";
    ctx.fillText(`${scoreP1} — ${scoreP2}`,640,285);
    let items=["PLAY AGAIN","MENU"];
    for(let i=0;i<items.length;i++){
      let sel=i===overSel;
      ctx.fillStyle= sel?"#3ae7c4":"#e6edf3";
      ctx.font= sel?"bold 24px monospace":"20px monospace";
      ctx.fillText((sel?"> ":"")+items[i]+(sel?" <":""),640,380+i*48);
    }
  }

  // debug overlay
  if(debugOverlay){
    ctx.fillStyle="rgba(0,0,0,0.72)";
    ctx.fillRect(0,0,420,230);
    ctx.fillStyle="#3ae7c4"; ctx.font="12px monospace"; ctx.textAlign="left"; ctx.textBaseline="top";
    let lines=[
      `screen: ${screen}`,
      `mode: ${mode}`,
      `score: ${scoreP1}-${scoreP2}`,
      `ball: x=${ball.x.toFixed(1)} y=${ball.y.toFixed(1)} vx=${ball.vx.toFixed(1)} vy=${ball.vy.toFixed(1)} speed=${ballSpeed().toFixed(1)} spin=${ball.spin.toFixed(1)} held=${ball.held}`,
      `paddle L: cy=${paddles.left.cy.toFixed(1)} vy=${paddles.left.vy.toFixed(1)}`,
      `paddle R: cy=${paddles.right.cy.toFixed(1)} vy=${paddles.right.vy.toFixed(1)}`,
      `simTime: ${simTime.toFixed(3)}  muted:${muted}`,
    ];
    lines.forEach((l,i)=> ctx.fillText(l,10,10+i*16));
  }
}

// --- input handling (real keyboard) ---
function handleMenuKey(code:string){
  if(screen==="title"){
    if(code==="ArrowUp"||code==="KeyW"){ menuSel=(menuSel+2)%3; }
    else if(code==="ArrowDown"||code==="KeyS"){ menuSel=(menuSel+1)%3; }
    else if(code==="Enter"||code==="Space"){ activateTitle(); }
  } else if(screen==="howto"){
    if(code==="Escape"||code==="Enter"||code==="Space"){ screen="title"; }
  } else if(screen==="paused"){
    if(code==="ArrowUp"||code==="KeyW") pauseSel=(pauseSel+2)%3;
    else if(code==="ArrowDown"||code==="KeyS") pauseSel=(pauseSel+1)%3;
    else if(code==="Enter"||code==="Space") activatePause();
    else if(code==="Escape"){ screen="playing"; if(driverControl && !aiControl) {/* keep driver*/} }
  } else if(screen==="matchover"){
    if(code==="ArrowUp"||code==="KeyW") overSel=(overSel+1)%2; // actually 2 items
    else if(code==="ArrowDown"||code==="KeyS") overSel=(overSel+1)%2;
    else if(code==="Enter"||code==="Space") activateOver();
  }
}
function activateTitle(){
  if(menuSel===0){ startMatchInternal("solo"); }
  else if(menuSel===1){ startMatchInternal("versus"); }
  else if(menuSel===2){ screen="howto"; }
}
function activatePause(){
  if(pauseSel===0) screen="playing";
  else if(pauseSel===1) { startMatchInternal(mode); }
  else if(pauseSel===2) { screen="title"; }
}
function activateOver(){
  if(overSel===0) startMatchInternal(mode);
  else screen="title";
}
function startMatchInternal(m:Mode){
  mode=m; scoreP1=0; scoreP2=0; winner=null;
  paddles.left.cy=360; paddles.right.cy=360;
  paddles.left.vy=0; paddles.right.vy=0;
  ball.spin=0;
  lastServeToward="left";
  simTime=0; aiDelayQueue=[];
  resetBallHold();
  // AI enabled flag for normal play
  // driverControl cleared on new match unless API will set it
  // but keep driverControl false for keyboard play
  // don't reset driverControl here if called via API? API startMatch will handle.
}

window.addEventListener("keydown", e=>{
  if(e.code==="Backquote"){ debugOverlay=!debugOverlay; return; }
  if(e.code==="KeyM"){ muted=!muted; if(muted) silence(); return; }
  // Pause toggle during play
  if((e.code==="Escape"||e.code==="KeyP") && (screen==="playing"||screen==="countdown")){
    screen="paused"; pauseSel=0; return;
  }
  if(e.code==="Escape" && screen==="paused"){ screen="playing"; return; }
  if(e.code==="Escape" && screen==="howto"){ screen="title"; return; }
  // menu nav
  if(screen==="title"||screen==="howto"||screen==="paused"||screen==="matchover"){
    if(["ArrowUp","ArrowDown","KeyW","KeyS","Enter","Space","Escape"].includes(e.code)){
      handleMenuKey(e.code);
      e.preventDefault();
    }
  }
  keys.set(e.code,true);
});
window.addEventListener("keyup", e=>{
  keys.set(e.code,false);
});

// --- audio (WebAudio blips) ---
let audioCtx: AudioContext|null=null;
function ensureAudio(){
  if(audioCtx) return;
  try{ audioCtx = new (window.AudioContext||(window as any).webkitAudioContext)(); }catch{}
}
function playSound(kind:"paddle"|"wall"|"score"){
  if(muted) return;
  ensureAudio();
  if(!audioCtx) return;
  let o=audioCtx.createOscillator(), g=audioCtx.createGain();
  o.connect(g); g.connect(audioCtx.destination);
  let now=audioCtx.currentTime;
  if(kind==="paddle"){ o.frequency.value=880; g.gain.setValueAtTime(0.18,now); g.gain.exponentialRampToValueAtTime(0.0001,now+0.09); o.start(now); o.stop(now+0.1); }
  else if(kind==="wall"){ o.frequency.value=320; g.gain.setValueAtTime(0.13,now); g.gain.exponentialRampToValueAtTime(0.0001,now+0.07); o.start(now); o.stop(now+0.08); }
  else { o.frequency.value=600; o.type="square"; g.gain.setValueAtTime(0.18,now); g.gain.exponentialRampToValueAtTime(0.0001,now+0.22); o.start(now); o.stop(now+0.23); setTimeout(()=>{ if(!audioCtx||muted) return; let o2=audioCtx!.createOscillator(), g2=audioCtx!.createGain(); o2.connect(g2); g2.connect(audioCtx!.destination); let nn=audioCtx!.currentTime; o2.frequency.value=900; g2.gain.setValueAtTime(0.14,nn); g2.gain.exponentialRampToValueAtTime(0.0001,nn+0.18); o2.start(nn); o2.stop(nn+0.2); },120); }
}
function silence(){ }

// --- main loop ---
let last = performance.now();
let acc=0;
function frame(now:number){
  requestAnimationFrame(frame);
  let dt = (now-last)/1000; last=now;
  dt = Math.min(dt,0.05);
  if(autoStep){
    acc+=dt;
    while(acc>=DT){
      if(screen==="playing"||screen==="countdown") doPhysicsStep();
      else {
        acc-=DT; continue;
      }
      acc-=DT;
    }
  }
  render();
}
requestAnimationFrame(frame);
document.addEventListener("click", ()=>{ ensureAudio(); }, {once:true});

// --- __carom API ---
function snapshot(){
  return {
    version:1,
    screen,
    mode,
    score:{p1:scoreP1,p2:scoreP2},
    winner,
    muted,
    paddles:{ left:{cy:paddles.left.cy, vy:paddles.left.vy}, right:{cy:paddles.right.cy, vy:paddles.right.vy}},
    ball:{ x:ball.x, y:ball.y, vx:ball.vx, vy:ball.vy, speed:ballSpeed(), spin:ball.spin, held:ball.held },
    simTime
  };
}
function caromReset(opts?:{seed?:number}){
  if(opts && typeof opts.seed==="number") setSeed(opts.seed);
  else setSeed(12345);
  screen="title"; mode="solo"; scoreP1=0; scoreP2=0; winner=null;
  paddles.left={cy:360,vy:0}; paddles.right={cy:360,vy:0};
  ball={x:640,y:360,vx:0,vy:0,spin:0,held:true};
  simTime=0; countdown=0; menuSel=0; pauseSel=0; overSel=0;
  autoStep=false; driverControl=false; aiControl=false; driverLeftVy=0; driverRightVy=0;
  trail=[]; aiDelayQueue=[]; keys.clear();
  lastServeToward="left";
}
function caromStartMatch(m:string){
  if(m!=="solo" && m!=="versus") throw new Error("mode must be solo or versus");
  mode=m as Mode;
  driverControl=true; // entering driver mode per spec: control ops put paddles under caller
  // default driver velocities 0
  driverLeftVy=0; driverRightVy=0;
  // reset aiControl default false
  // do not keep driver? Actually startMatch itself is control op -> driverControl true
  scoreP1=0; scoreP2=0; winner=null;
  paddles.left.cy=360; paddles.right.cy=360;
  paddles.left.vy=0; paddles.right.vy=0;
  ball.spin=0;
  lastServeToward="left";
  simTime=0; aiDelayQueue=[];
  resetBallHold();
  autoStep=false;
}
function caromServe(){
  // serve immediately regardless of current screen state if in countdown/playing
  if(screen==="countdown"||screen==="playing"||screen==="paused"){
    if(screen==="paused") screen="playing";
    ball.held=false;
    // generate serve toward lastServeToward (if not set, toward left already)
    let dir = lastServeToward==="left"?-1:1;
    let angDeg = randRange(-30,30);
    if(Math.abs(angDeg)<5) angDeg = angDeg>=0?5:-5;
    let ang=angDeg*Math.PI/180;
    ball.vx = dir*SERVE_SPEED*Math.cos(ang);
    ball.vy = SERVE_SPEED*Math.sin(ang);
    ball.spin=0;
    screen="playing";
    autoStep=false;
  } else {
    // if called outside match, start a match first? spec says on live rally it re-serves; but allow anyway
    ball.x=640; ball.y=360; ball.spin=0;
    let dir = lastServeToward==="left"?-1:1;
    let angDeg = randRange(-30,30);
    if(Math.abs(angDeg)<5) angDeg = angDeg>=0?5:-5;
    let ang=angDeg*Math.PI/180;
    ball.vx = dir*SERVE_SPEED*Math.cos(ang);
    ball.vy = SERVE_SPEED*Math.sin(ang);
    ball.held=false;
    screen="playing";
  }
}
function caromSetScore(p1:number,p2:number){
  scoreP1=p1; scoreP2=p2;
}
function caromSetPaddle(side:string, state:any){
  driverControl=true;
  autoStep=false;
  if(side==="left"){
    if(state.cy!==undefined) paddles.left.cy=clamp(state.cy,55,665);
    if(state.vy!==undefined) driverLeftVy=state.vy;
    paddles.left.vy=driverLeftVy;
  } else if(side==="right"){
    if(state.cy!==undefined) paddles.right.cy=clamp(state.cy,55,665);
    if(state.vy!==undefined) driverRightVy=state.vy;
    paddles.right.vy=driverRightVy;
  }
}
function caromSetBall(index:number, state:any){
  if(index!==0) throw new Error("only index 0");
  driverControl=true; autoStep=false;
  if(state.x!==undefined) ball.x=state.x;
  if(state.y!==undefined) ball.y=state.y;
  if(state.vx!==undefined) ball.vx=state.vx;
  if(state.vy!==undefined) ball.vy=state.vy;
  if(state.spin!==undefined) ball.spin=clamp(state.spin,-900,900);
  if(state.held!==undefined) ball.held=state.held;
  // ensure ball not held after setting velocity? keep as provided
}
function caromSetAiControl(enabled:boolean){
  aiControl=!!enabled;
  if(enabled) driverControl=true; // stays driver but right handled by AI
}
function injectKey(code:string, down:boolean){
  keys.set(code, down);
  // one-shot actions immediate when down
  if(down){
    if(code==="KeyM"){ muted=!muted; }
    else if((code==="Escape"||code==="KeyP") && (screen==="playing"||screen==="countdown")){
      screen="paused"; pauseSel=0;
    } else if(code==="Escape" && screen==="paused"){ screen="playing"; }
    else if(code==="Escape" && screen==="howto"){ screen="title"; }
    else if(screen==="title"||screen==="howto"||screen==="paused"||screen==="matchover"){
      // menu navigation via keyDown as well
      if(["ArrowUp","ArrowDown","KeyW","KeyS","Enter","Space","Escape"].includes(code)){
        // Avoid double handling for Space/Enter that would be handled also as menu movement
        // Handle immediate confirm/move
        if(screen==="title"){
          if(code==="ArrowUp"||code==="KeyW") menuSel=(menuSel+2)%3;
          else if(code==="ArrowDown"||code==="KeyS") menuSel=(menuSel+1)%3;
          else if(code==="Enter"||code==="Space") activateTitle();
        } else if(screen==="howto"){
          if(code==="Escape"||code==="Enter"||code==="Space") screen="title";
        } else if(screen==="paused"){
          if(code==="ArrowUp"||code==="KeyW") pauseSel=(pauseSel+2)%3;
          else if(code==="ArrowDown"||code==="KeyS") pauseSel=(pauseSel+1)%3;
          else if(code==="Enter"||code==="Space") activatePause();
        } else if(screen==="matchover"){
          if(code==="ArrowUp"||code==="KeyW"||code==="ArrowDown"||code==="KeyS") overSel=(overSel+1)%2;
          else if(code==="Enter"||code==="Space") activateOver();
        }
      }
    }
  }
}

(window as any).__carom = {
  version:1,
  reset: caromReset,
  step: (ticks:number)=>{
    if(!Number.isInteger(ticks)||ticks<0) throw new Error("ticks must be non-negative integer");
    autoStep=false;
    stepTicks(ticks);
  },
  setAutoStep: (enabled:boolean)=>{ autoStep=!!enabled; },
  snapshot,
  startMatch: caromStartMatch,
  serve: caromServe,
  setScore: caromSetScore,
  setPaddle: caromSetPaddle,
  setBall: caromSetBall,
  setAiControl: caromSetAiControl,
  keyDown: (code:string)=> injectKey(code,true),
  keyUp: (code:string)=> injectKey(code,false),
  press: (code:string)=>{ injectKey(code,true); injectKey(code,false); }
};
