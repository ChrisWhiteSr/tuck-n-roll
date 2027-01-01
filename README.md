# Tuck 'n Roll

A 3D WebGL motorcycle racing, motocross, and riding-ergonomics simulator built with Three.js, TypeScript, Web AudioWorklet DSP, and Logitech G920 wheel/pedal support.

**Play Live:** [https://chriswhitesr.github.io/tuck-n-roll/](https://chriswhitesr.github.io/tuck-n-roll/)  
**Watch Official 30s Trailer:** [https://chriswhitesr.github.io/tuck-n-roll/trailer.html](https://chriswhitesr.github.io/tuck-n-roll/trailer.html)

## Highlights

- **47 Motorcycles** spanning classic 90s superbikes (Ducati 916/748/900SS/ST4, Honda CBR900RR Fireblade, CBR1100XX Super Blackbird, CBR600RR, Yamaha R1/R6/R3), hyperbikes (Suzuki Hayabusa, Turbo Hayabusa, Kawasaki Ninja H2), British/Italian twins & triples (Triumph Speed Triple, Sprint ST, Moto Guzzi V11/V7, Aprilia RS660), and **4 classic 2-stroke motocross machines** (Honda CR500R, CR80R, 1989 Yamaha YZ490, KTM 250 SX).
- **4 Tracks:**
  - **Pacific Coast Canyon** (3.48 km) — coastal sweepers & cliffs
  - **Alpenpass GP Circuit** (3.57 km) — alpine elevation & hairpins
  - **Neo-Tokyo Midnight Express** (3.76 km) — neon rain-slick highway
  - **Redwood Dirt MX Park** (1.85 km) — red-clay motocross with 13 jumps/whoops & 24° switchback berms
- **Living Helmet Cam & Deep Chin-on-Tank Tuck:** Working rearview mirrors, real motorcycle dashboard clusters with live telemetry, twisting grip/levers, curvature look-to-apex, horizon stabilization, and realistic deep aerodynamic tuck (`Shift`).
- **Real Engine Audio DSP:** Pitch-synchronous crank-phase-locked `AudioWorklet` playback using real motorcycle recordings, seamlessly blended with a band-limited crank-order harmonic synthesizer.
- **Controls:** Keyboard (`WASD` / Arrows, `Shift` tuck, `E`/`Q` shift, `C` camera, `R` reset), Gamepad, and simultaneous Logitech G920 wheel + pedals + optional Windows DirectInput force-feedback bridge (`tools/g920-ffb-bridge/`).

## Local Development

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
npm run preview
```
