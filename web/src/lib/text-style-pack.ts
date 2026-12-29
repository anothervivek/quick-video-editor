// The big set of text styles, one line each: name | font | treatment | colors |
// sample words | entrance | extras. All ours, set in the fonts that come with
// the app, so they look the same on a Mac and a PC. text-styles.ts turns the
// lines into looks.
//
// Colors are hex without '#', the letters first; what the others are for is
// said next to each treatment. Extras: caps, lower, i (italic), b (bold weight),
// sp=letter spacing, sz=size, cv=curve, r=box corners, pad=box padding.

import type { TextStyle } from './project';

type Look = Partial<TextStyle>;
const c = (hex: string | undefined, or: string) => '#' + (hex ?? or);
const box = (color: string, opacity = 100, radius = 12, pad = 30): Look => ({ background: true, bgColor: color, bgOpacity: opacity, bgRadius: radius, bgPad: pad });
const soft: Look = { shadow: true, shadowColor: '#000000a6', shadowBlur: 22, shadowDist: 3 };
const none: Look = { shadow: false };
const hard = (color: string, dist: number, angle = 135): Look => ({ shadow: true, shadowColor: color + 'ff', shadowBlur: 0, shadowDist: dist, shadowAngle: angle });

export const TREATMENTS: Record<string, (p: string[]) => Look> = {
  soft: () => soft,
  flat: () => none,
  // letters, outline
  line: (p) => ({ ...none, stroke: 6, strokeColor: c(p[1], '000000') }),
  // letters, outline and its shadow
  heavy: (p) => ({ ...hard(c(p[1], '111111'), 9, 90), stroke: 9, strokeColor: c(p[1], '111111') }),
  // letters, outline, second outline
  double: (p) => ({ ...none, stroke: 6, strokeColor: c(p[1], '111111'), outline2: { width: 7, color: c(p[2], 'ffffff') } }),
  // letters, block, outline
  block: (p) => ({ ...none, depth: { size: 14, color: c(p[1], '111111'), angle: 45 }, ...(p[2] ? { stroke: 4, strokeColor: c(p[2], '111111') } : {}) }),
  tower: (p) => ({ ...none, depth: { size: 22, color: c(p[1], '111111'), angle: 90 }, ...(p[2] ? { stroke: 4, strokeColor: c(p[2], '111111') } : {}) }),
  // from, to
  grad: (p) => ({ ...soft, gradient: { color: c(p[1], 'ffffff'), angle: 90 } }),
  side: (p) => ({ ...soft, gradient: { color: c(p[1], 'ffffff'), angle: 0 } }),
  // from, to, outline
  gradline: (p) => ({ ...none, gradient: { color: c(p[1], 'ffffff'), angle: 90 }, stroke: 6, strokeColor: c(p[2], '111111') }),
  // from, to, block, outline
  gradblock: (p) => ({ ...none, gradient: { color: c(p[1], 'ffffff'), angle: 90 }, depth: { size: 13, color: c(p[2], '111111'), angle: 60 }, ...(p[3] ? { stroke: 4, strokeColor: c(p[3], '111111') } : {}) }),
  // from, to, outline, second outline
  graddouble: (p) => ({ ...none, gradient: { color: c(p[1], 'ffffff'), angle: 90 }, stroke: 6, strokeColor: c(p[2], '111111'), outline2: { width: 7, color: c(p[3], 'ffffff') } }),
  // letters, shadow
  hard: (p) => hard(c(p[1], '111111'), 9),
  // letters, glow
  glow: (p) => ({ ...none, glow: 70, glowColor: c(p[1], '22d3ee') }),
  // glow, tube: letters drawn as a line of light
  tube: (p) => ({ ...none, opacity: 0, stroke: 2.5, strokeColor: c(p[0], 'ffffff'), glow: 75, glowColor: c(p[1], 'ff2bd6') }),
  hollow: (p) => ({ ...none, opacity: 0, stroke: 3, strokeColor: c(p[0], 'ffffff') }),
  // outline of the letters, block
  shell: (p) => ({ ...none, stroke: 3, strokeColor: c(p[1], '111111'), depth: { size: 10, color: c(p[2] ?? p[1], '111111'), angle: 135 } }),
  // letters, box
  box: (p) => ({ ...none, ...box(c(p[1], '000000')) }),
  pill: (p) => ({ ...none, ...box(c(p[1], '000000'), 100, 100, 42) }),
  glass: (p) => ({ ...soft, ...box(c(p[1], '10151c'), 45, 28, 38) }),
  // letters, box behind every line
  lines: (p) => ({ ...none, ...box(c(p[1], '000000'), 100, 6, 22), bgMode: 'lines' as const }),
  roundlines: (p) => ({ ...none, ...box(c(p[1], '000000'), 100, 34, 28), bgMode: 'lines' as const }),
  // letters, line around them
  frame: (p) => ({ ...none, ...box('#000000', 0, 0, 36), bgLine: { width: 5, color: c(p[1] ?? p[0], 'ffffff') } }),
  // letters, box, line around the box
  card: (p) => ({ ...none, ...box(c(p[1], 'ffffff'), 100, 14, 34), bgLine: { width: 6, color: c(p[2], '111111') } }),
  // letters, white cut-out edge
  cutout: (p) => ({ shadow: true, shadowColor: '#00000073', shadowBlur: 14, shadowDist: 5, shadowAngle: 90, stroke: 12, strokeColor: c(p[1], 'ffffff') }),
};

export const PACK: { id: string; name: string; rows: string }[] = [
  { id: 'headline', name: 'Headline', rows: `
Front page|Anton|soft|ffffff|FRONT PAGE|letters-rise|caps sp=2
Billboard|Bebas Neue|soft|ffffff|BILLBOARD|rise|sp=4 sz=120
Heavyweight|Archivo Black|soft|ffffff|Heavyweight|pop
Slimline|League Gothic|soft|ffffff|SLIMLINE|letters-rise|caps sp=4 sz=130
Main event|Oswald|soft|ffffff|MAIN EVENT|slide-up|caps b
Inkwell|Alfa Slab One|soft|fff6e5|Inkwell|zoom-out
Sunbeam|Anton|soft|ffd60a|SUNBEAM|pop|caps
Red alert|Anton|line|ffffff,d61f1f|RED ALERT|stamp|caps
Black tie|Archivo Black|line|111111,ffffff|BLACK TIE|pop|caps
Two tone|Bebas Neue|hard|ffffff,e63946|TWO TONE|slide-right|sz=120
Offset lime|Archivo Black|hard|111111,b8ff29|OFFSET|slide-left|caps
Offset sky|Anton|hard|ffffff,1d8cff|SKYLINE|slide-up|caps
Kickoff|Teko|block|ffffff,1f3bff|KICKOFF|slide-right|caps b sz=120
Overtime|Saira Condensed|heavy|ffe14d,14213d|OVERTIME|zoom-in|caps b i
Scoreboard|Big Shoulders Display|soft|ff9f1c|SCOREBOARD|letters-fade|caps b sz=110
Newsroom|Fjalla One|lines|ffffff,c1121f|Breaking now|wipe
Deadline|Staatliches|lines|111111,ffd60a|DEADLINE|wipe|sz=100
Wide load|Unbounded|soft|ffffff|Wide load|letters-fade|b sz=70
Launch day|Unbounded|grad|ffffff,8ab4ff|Launch day|rise-blur|b sz=70
Loud|Dela Gothic One|line|ffffff,111111|LOUD|pop|caps
Block party|Rubik Mono One|block|ffffff,ff3d81|PARTY|bounce-up|sz=80
Concrete|Black Ops One|grad|f2f2f2,8d99ae|CONCRETE|stamp|caps
Steel|Russo One|gradline|ffffff,9fb3c8,1b263b|STEEL|zoom-blur|caps
Fast lane|Racing Sans One|hard|ffffff,ff5400|Fast lane|whip-right|sz=110
Poster|Passion One|heavy|ffffff,1a1a1a|POSTER|pop|caps b sz=110
Marquee|Gravitas One|soft|fff3d6|Marquee|letters-fade
Heavy ink|Ultra|soft|ffffff|Heavy ink|zoom-out
Big round|Paytone One|line|ffffff,ff6d00|Big round|bounce
Stacker|Londrina Solid|heavy|fff1a8,2b2d42|STACKER|drop|caps b sz=120
Bowled over|Bowlby One|block|ffd166,ef476f|Bowled over|bounce-up|sz=80
Iron|Germania One|soft|e8e8e8|Iron will|slide-up|sz=110
Main street|League Spartan|soft|ffffff|Main street|rise|b
Tall order|Barlow Condensed|frame|ffffff|TALL ORDER|wipe|caps b sp=4
` },
  { id: 'block', name: '3D', rows: `
Arcade block|Rubik Mono One|block|ffe14d,d00000,111111|LEVEL UP|pop|sz=74
Candy block|Titan One|tower|ffffff,ff5fa2|Candy|bounce-up
Ocean block|Lilita One|tower|e0fbff,0077b6|Ocean|bounce-up|sz=110
Grass block|Luckiest Guy|tower|d9ff8a,2d6a4f,1b4332|GRASS|bounce-up
Gold bar|Alfa Slab One|gradblock|fff3b0,f4a100,7a4b00|GOLD BAR|stamp|caps
Silver bar|Alfa Slab One|gradblock|ffffff,a9b4c2,3d4654|SILVER|stamp|caps
Copper bar|Alfa Slab One|gradblock|ffd9b8,c8693a,5a2a12|COPPER|stamp|caps
Ruby|Anton|gradblock|ff9aa2,d00032,4a0013|RUBY|zoom-out|caps
Emerald|Anton|gradblock|b7ffd8,06a55b,03402a|EMERALD|zoom-out|caps
Sapphire|Anton|gradblock|b8dcff,1662d6,081c4a|SAPPHIRE|zoom-out|caps
Amethyst|Anton|gradblock|ecd1ff,8a35e0,2f0a57|AMETHYST|zoom-out|caps
Skyscraper|Bebas Neue|tower|ffffff,2f3e5c|SKYSCRAPER|rise|sz=130
Brickwork|Bowlby One|block|ffcab1,9d2c12|Bricks|drop
Toy box|Chango|block|ffef5c,3a86ff|Toy box|elastic|sz=80
Bubblegum|Fredoka|tower|ffd6ec,e0218a|Bubblegum|bounce-up|b sz=104
Plum pudding|Rammetto One|tower|ffd1ff,6a0572|Plum|bounce-up
Tangerine|Lilita One|gradblock|ffe08a,ff7a00,8f2d00|Tangerine|pop|sz=108
Mint chip|Lilita One|gradblock|ffffff,8ff0c8,1f6f54|Mint chip|pop|sz=108
Night market|Bungee|block|ffef9f,ff206e,2d0036|NIGHT|slide-up
Corner shop|Bungee|tower|ffffff,00a896|CORNER|slide-up
Building bricks|Baloo 2|tower|ffffff,e63946,9d0208|Play day|bounce-up|b sz=112
Punchline|Archivo Black|block|ffffff,111111|PUNCHLINE|pop|caps
Pink slab|Alfa Slab One|block|ffffff,ff4d8d|Pink slab|slide-right
Royal slab|Ultra|block|ffe9b0,4b1fa8|Royal|zoom-out
Deep freeze|Dela Gothic One|gradblock|ffffff,7cd8ff,0a4c7a|FREEZE|zoom-blur|caps
Lava cake|Dela Gothic One|gradblock|fff275,ff3c00,5c0000|LAVA|zoom-blur|caps
Cardboard|Passion One|block|f3d9b1,8a5a2b,5c3a17|CARDBOARD|drop|caps b sz=110
Chalk block|Cabin Sketch|block|ffffff,3b4252|Chalk|rise|b sz=104
` },
  { id: 'gradient', name: 'Gradient', rows: `
Sunset|Poppins Black|grad|ffd166,ff3d68|Sunset|rise
Sunrise|Montserrat Black|side|ff8a00,ffe259|Sunrise|wipe
Aurora|Outfit|side|7cffcb,74a8ff|Aurora|letters-fade|b sz=104
Lagoon|Sora|side|24fe9a,1fb6ff|Lagoon|letters-fade|b
Cotton candy|Poppins Black|side|ff9ee5,8fd3ff|Cotton candy|rise|sz=80
Peach|DM Serif Display|grad|ffe5c2,ff7e5f|Peach|letters-fade
Violet hour|Playfair Display|grad|f3e7ff,a06bff|Violet hour|letters-fade|b
Rose gold|Playfair Display|grad|ffe9e0,d98a7b|Rose gold|letters-fade|b
Champagne|Cinzel|grad|fff8e1,c9a24b|CHAMPAGNE|letters-fade|b sp=8 sz=70
Golden hour|Abril Fatface|grad|fff1b8,f09819|Golden hour|rise-blur
Frost|Montserrat Black|grad|ffffff,9bd7ff|FROST|blur|caps
Chrome|Michroma|gradline|ffffff,8e9eab,22282e|CHROME|zoom-blur|caps sz=70
Chili|Anton|gradline|ffe000,ff0000,3b0000|CHILI|pop|caps
Berry|Lilita One|gradline|ff9bd2,c2185b,3e0021|Berry|pop|sz=110
Citrus|Lilita One|gradline|f9ff7a,7fce00,1f3b00|Citrus|pop|sz=110
Blueprint|Space Grotesk|grad|ffffff,5b8cff|Blueprint|rise|b
Ultraviolet|Unbounded|side|7f5cff,ff5cf4|Ultraviolet|rise-blur|b sz=66
Hyperspace|Orbitron|side|00f0ff,ff00e5|HYPERSPACE|zoom-blur|caps b sz=66
Dragonfruit|Bangers|gradline|ffffff,ff4fa3,3a0030|Dragonfruit|pop|sz=110
Tropical|Shrikhand|gradline|fff04a,ff5e3a,5b0e2d|Tropical|swing
Forest|Bebas Neue|grad|d9f99d,15803d|FOREST|rise|sz=124
Storm|Oswald|grad|ffffff,64748b|STORM|slide-up|caps b
Midnight|Syne|side|9db2ff,e2b0ff|Midnight|blur|b sz=100
Honey|Fraunces|grad|fff2c4,e8a317|Honey|letters-fade|b
Glacier|Urbanist|side|e0f7ff,5ac8fa|Glacier|rise|b sz=104
Ember|Cinzel Decorative|grad|ffe29a,d94800|Ember|letters-fade|b
Mermaid|Pacifico|side|6ee7ff,c28bff|Mermaid|wipe
Ice pop|Fredoka|graddouble|fff76a,ff4f8b,ffffff,ff4f8b|Ice pop|bounce|b sz=100
Superstar|Luckiest Guy|graddouble|fffbd0,ffb800,7a2e00,ffffff|SUPERSTAR|pop|sz=88
Main character|Montserrat Black|side|ffffff,ffb3d9|Main character|rise-blur|sz=70
` },
  { id: 'neon', name: 'Neon', rows: `
Open late|Monoton|glow|ffe3f7,ff2bd6|OPEN|letters-fade|sz=90
Blue sign|Monoton|glow|e3fbff,00c2ff|CLUB|letters-fade|sz=90
Diner|Yellowtail|glow|fff3e0,ff7a00|Diner|wipe|sz=120
Cocktails|Mr Dafoe|glow|ffe9fb,ff3ec8|Cocktails|wipe|sz=120
After dark|Sacramento|glow|f0e6ff,9b5cff|After dark|wipe|sz=130
Laser|Audiowide|glow|e6fff2,00ff85|LASER|wipe|caps
Red room|Oswald|glow|ffe1e1,ff1f1f|RED ROOM|letters-fade|caps b
Lime sign|Righteous|glow|f7ffe0,a6ff00|Lime|letters-fade
Tube pink|Fredoka|tube|ffd9f4,ff2bd6|hello|letters-fade|b sz=112
Tube blue|Fredoka|tube|d9f6ff,009dff|hello|letters-fade|b sz=112
Tube green|Outfit|tube|dcffe9,00e676|go go go|letters-fade|b
Tube gold|Righteous|tube|fff4cc,ffb300|Gold room|letters-fade
Tube violet|Poppins Black|tube|efe2ff,8f3dff|VIBES|letters-fade|caps
Pixel glow|Press Start 2P|glow|e9ffe9,39ff14|READY|typewriter|sz=56
Terminal glow|VT323|glow|d8ffd8,25d366|> hello_|typewriter|sz=110
Hologram|Orbitron|glow|dffcff,19e3ff|HOLOGRAM|glitch|caps b sz=68
Synth rider|Audiowide|glow|ffd6fb,b026ff|RIDER|slide-right|i
Moonlight|Italiana|glow|ffffff,a9c1ff|Moonlight|blur|sz=104
Candlelight|Great Vibes|glow|fff3d1,ff9d2e|Candlelight|wipe|sz=120
Radioactive|Black Ops One|glow|f4ff9e,b6ff00|DANGER|zoom-blur|caps
Ice bar|Bungee Hairline|glow|ffffff,38bdf8|ICE BAR|letters-fade
Karaoke bar|Righteous|glow|ffffff,ff4d6d|Karaoke bar|letters-fade
Halo|Outfit|glow|ffffff,ffffff|Halo|blur|b sz=110
` },
  { id: 'boxes', name: 'Boxes', rows: `
Yellow lines|Montserrat|lines|111111,ffe14d|one box\\nfor every line|wipe|b sz=64
White lines|Inter|lines|111111,ffffff|clean and\\neasy to read|wipe|b sz=60
Black lines|Inter|lines|ffffff,000000|clean and\\neasy to read|wipe|b sz=60
Pink lines|Poppins|lines|ffffff,ff2e74|say it\\nout loud|slide-right|b sz=64
Mint lines|DM Sans|lines|06372b,8ff0c8|small tips\\nbig change|wipe|b sz=62
Blue lines|Work Sans|lines|ffffff,1d4ed8|what we\\nfound out|wipe|b sz=62
Soft story|Plus Jakarta Sans|roundlines|111111,ffffff|my morning\\nroutine|pop|b sz=58
Dark story|Plus Jakarta Sans|roundlines|ffffff,111111|my morning\\nroutine|pop|b sz=58
Lilac story|Fredoka|roundlines|3b0a57,e7d1ff|get ready\\nwith me|pop|b sz=66
Peach story|Fredoka|roundlines|5a1f00,ffd3b0|weekend\\nin my life|pop|b sz=66
Marker pen|Permanent Marker|lines|111111,b8ff29|read this!|wipe|sz=76
Tape|Special Elite|lines|1f1f1f,f1e4c3|exhibit A|wipe|sz=70
Label maker|Space Mono|box|ffffff,1e1e1e|LABEL MAKER|typewriter|caps b sz=54 sp=8 r=4
Red tab|Oswald|box|ffffff,d90429|LIVE NOW|slide-right|caps b sz=70 r=4
Green tab|Oswald|box|ffffff,087f5b|OPEN TODAY|slide-right|caps b sz=70 r=4
Sale tag|Anton|box|ffef00,d00000|SALE 50%|pop|caps r=6
Price tag|Archivo Black|pill|111111,ffd60a|only $9|pop|sz=70
New|Archivo Black|pill|ffffff,ff2d55|NEW|pop|sz=64
Handle|DM Sans|pill|ffffff,111111|@yourname|pop|b sz=54
Follow|Poppins|pill|ffffff,1d8cff|Follow for more|pop|b sz=54
Blush pill|Fraunces|pill|6b1f3a,ffd9e2|just a note|pop|b sz=62
Glass note|Manrope|glass|ffffff,10151c|quiet note|fade|b sz=60
Glass serif|Instrument Serif|glass|ffffff,1b1420|a softer note|fade|sz=80
Thin frame|Josefin Sans|frame|ffffff|FRAMED|wipe|caps b sp=20 sz=66
Gold frame|Cinzel|frame|f6dc96,c9a24b|INVITED|letters-fade|b sp=10 sz=64
Neon frame|Orbitron|frame|b8fffb,00e5ff|ACCESS|zoom-blur|caps b sz=62
Red frame|Staatliches|frame|ff4d4d|CLASSIFIED|stamp|sz=96
Comic card|Bangers|card|111111,ffffff,111111|Meanwhile...|pop|sz=80
Butter card|Lilita One|card|5b2a00,ffe58a,5b2a00|Recipe|pop|sz=84
Sky card|Baloo 2|card|0b3954,c9f0ff,0b3954|Did you know?|pop|b sz=70
Index card|Courier Prime|card|222222,fffdf5,c9c2ae|step one|typewriter|b sz=60
Pink card|Paytone One|card|ffffff,ff5fa2,ffffff|big news|pop|sz=74
` },
  { id: 'sticker', name: 'Stickers', rows: `
Die cut|Lilita One|cutout|111111,ffffff|die cut|pop|sz=104
Die cut red|Luckiest Guy|cutout|e63946,ffffff|YUM!|pop
Die cut blue|Titan One|cutout|1d6bff,ffffff|so cool|pop
Die cut green|Chewy|cutout|2b9348,ffffff|fresh!|pop|sz=110
Die cut pink|Fredoka|cutout|ff2e93,ffffff|love it|pop|b sz=108
Die cut orange|Baloo 2|cutout|ff6b00,ffffff|so good|pop|b sz=108
Die cut violet|Paytone One|cutout|7b2ff7,ffffff|new drop|pop
Black vinyl|Lilita One|cutout|ffffff,111111|vinyl|pop|sz=104
Marker cut|Permanent Marker|cutout|111111,ffffff|my notes|pop
Brush cut|Caveat Brush|cutout|0f4c5c,ffffff|hand made|pop|sz=110
Script cut|Pacifico|cutout|ff4d6d,ffffff|sweet|pop
Lobster cut|Lobster|cutout|c1121f,fff3d6|Fresh daily|pop|sz=104
Candy ring|Titan One|double|ffffff,ff2e93,ffd6ec|yay!|bounce
Lime ring|Titan One|double|ffffff,3a7d00,d5ff9e|zesty|bounce
Blue ring|Fredoka|double|ffffff,1463ff,bfe0ff|splash|bounce|b sz=110
Sunny ring|Luckiest Guy|double|ffd60a,111111,ffffff|SUNNY|bounce
Grape ring|Chango|double|ffffff,6a1b9a,ead1ff|grape|bounce|sz=84
Fire ring|Bangers|double|fff200,e01e00,ffffff|HOT HOT|pop|sz=112
Cookie|Chewy|double|7a4419,ffe8c7,7a4419|cookie|bounce|sz=108
Bubble tea|Modak|double|ffffff,8d5524,ffe3c2|boba|bounce
Berry jam|Shrikhand|double|ffffff,a4133c,ffccd5|berry|swing
Cloud|Rubik Bubbles|double|ffffff,7cc6fe,ffffff|cloudy|rise
Cherry|Lobster|double|ffffff,d00000,ffd6d6|cherry|pop|sz=104
Checkout|Paytone One|double|111111,ffd60a,111111|deal!|pop
` },
  { id: 'comic', name: 'Comic', rows: `
Kapow|Bangers|heavy|ffe600,d00000|KAPOW!|pop|sz=124
Zap|Bangers|gradblock|fff700,ff9500,111111,111111|ZAP!|zoom-blur|sz=124
Boom|Luckiest Guy|gradblock|ffee58,ff3d00,1a0000,1a0000|BOOM!|zoom-out
Whoosh|Knewave|hard|ffffff,1d8cff|whoosh|whip-right|sz=104
Splat|Rubik Wet Paint|line|7bff00,143d00|SPLAT|drop|caps
Hero|Bangers|block|ffffff,1f3bff,111111|HERO TIME|slide-up|sz=112
Villain|Bangers|block|c7ff2e,3d0066,111111|VILLAIN|glitch|sz=112
Speech|Patrick Hand|card|111111,ffffff,111111|hey, you!|pop|sz=84
Thought|Gloria Hallelujah|roundlines|222222,ffffff|hmm...|pop|sz=66
Narrator|Bangers|box|111111,ffe066|Later that day...|wipe|sz=66 r=2
Manga|Dela Gothic One|double|111111,ffffff,111111|NANI?!|stamp|caps
Crash|Frijole|heavy|ffffff,111111|CRASH|stamp|sz=80
Giggle|Chewy|heavy|ffd1ec,8c1d5a|hehe|bounce|sz=112
Doodle|Londrina Outline|soft|ffffff|doodle|letters-fade|sz=124
Sketchbook|Cabin Sketch|soft|ffffff|Sketchbook|letters-fade|b
Newsprint|Fredericka the Great|soft|fff8e7|Newsprint|letters-fade
Paint bucket|Rubik Wet Paint|line|ff4fa3,4a0028|drippy|drop
Punch|Sigmar One|heavy|ffffff,ff1744|PUNCH|stamp|sz=84
Bouncy|Rammetto One|heavy|9bf6ff,0b3954|bouncy|bounce|sz=80
Goofy|Mystery Quest|heavy|ffe14d,4a148c|goofy|elastic|sz=110
Cartoon|Titan One|gradblock|ffffff,ffd23f,c1440e,5c1a00|Cartoon|bounce
Freeze frame|Bangers|cutout|111111,ffffff|yep, that's me|pop|sz=88
` },
  { id: 'retro', name: 'Retro', rows: `
Seventies|Shrikhand|tower|ffe8b6,d9480f|Groovy|swing
Disco|Righteous|gradblock|ffe29a,ff5e62,5b1a4a|DISCO|spin|caps
Boogie|Chango|shell|ffd166,7a1f00,ef476f|boogie|swing|sz=80
Roller rink|Bungee Shade|soft|ff9ecb|ROLLER|slide-right|sz=76
Boardwalk|Bungee Inline|soft|ffd23f|BOARDWALK|slide-up|sz=80
Jukebox|Lobster|hard|fff0d0,c1121f|Jukebox|wipe|sz=112
Drive-in|Yellowtail|hard|ffffff,ff4d6d|Drive-in|wipe|sz=124
Soda shop|Damion|hard|fff5f5,e63946|Soda shop|wipe|sz=120
Ball game|Kaushan Script|heavy|ffffff,14213d|Ball game|whip-right|sz=104
Mixtape|Permanent Marker|soft|ffffff|mixtape vol.1|wipe|sz=80
Eighties|Mr Dafoe|glow|ffe3fb,ff2bd6|Eighties|whip-right|sz=130
Outrun|Faster One|gradline|ffe600,ff0080,240046|OUTRUN|whip-right|sz=96
Grid runner|Monoton|side|00e5ff,ff00c8|GRID|letters-fade|sz=94
Eight bit|Press Start 2P|hard|ffffff,ff004d|GAME ON|typewriter|sz=54
Coin up|Press Start 2P|tower|ffec27,ab5236|INSERT COIN|typewriter|sz=46
Pixel art|Pixelify Sans|line|fff1e8,1d2b53|pixel art|typewriter|b sz=92
Save point|Silkscreen|box|ffffff,1d2b53|SAVE POINT|typewriter|b sz=56 r=0
Green screen|VT323|soft|33ff66|C:\\\\> run|typewriter|sz=112
VHS|VT323|hard|ffffff,ff0044|PLAY >|glitch|sz=120
Typewritten|Special Elite|soft|f5efe0|Dear diary,|typewriter
Case file|Cutive Mono|lines|111111,e9e1cc|case no. 27|typewriter|sz=62
Saloon|Rye|heavy|ffe2b0,5b2a00|SALOON|swing|sz=88
Wanted|Sancreek|soft|f0d9a8|WANTED|stamp|caps sz=108
Frontier|Ewert|soft|ffd9a0|FRONTIER|letters-fade|sz=70
Speakeasy|Limelight|grad|fff3cd,c99a2e|Speakeasy|letters-fade|sz=88
Ballroom|Poiret One|soft|ffeccf|BALLROOM|letters-fade|caps sp=16
Subway|Train One|soft|ffffff|SUBWAY|slide-left|caps
Atomic|Atomic Age|hard|fdf0d5,00a6a6|Atomic|spin
Zebra|Zen Tokyo Zoo|soft|ffffff|ZEBRA|letters-fade|sz=110
Old film|Fredericka the Great|flat|efe6d0|The film|zoom-blur
` },
  { id: 'elegant', name: 'Elegant', rows: `
Editorial|Playfair Display|soft|ffffff|Editorial|letters-fade|i
Couture|Bodoni Moda|soft|ffffff|COUTURE|letters-fade|caps sp=14 sz=76
Atelier|Cormorant Garamond|soft|fffaf0|Atelier|letters-fade|i sz=112
Gallery|Marcellus|soft|ffffff|GALLERY|letters-fade|caps sp=26 sz=66
Monument|Cinzel|soft|ffffff|MONUMENT|letters-fade|sp=10 sz=72
Magazine|Abril Fatface|soft|ffffff|Magazine|rise-blur
Paris|Italiana|soft|fff4e6|Paris|letters-fade|sz=120
Quiet luxury|Prata|soft|f2ebdf|Quiet luxury|rise-blur|sz=76
Novel|EB Garamond|soft|fffdf5|Chapter one|letters-fade|i
Manuscript|Libre Baskerville|soft|fff9ea|A true story|letters-fade|i sz=72
Hotel|Yeseva One|soft|ffe8c9|Hotel Luna|rise-blur
Gloss|Gloock|soft|ffffff|Gloss|rise-blur|sz=108
Fine print|Instrument Serif|soft|ffffff|Fine print|blur|i sz=108
Interview|Lora|soft|ffffff|In conversation|letters-fade|i b sz=70
Museum|Cormorant Garamond|frame|ffffff,ffffff|MUSEUM|fade|caps b sp=18 sz=70
Ivory|Merriweather|soft|fff7e6|Ivory|letters-fade|b
Palace|Cinzel Decorative|grad|fff6d5,b8862b|Palace|letters-fade|b
Emerald room|Rozha One|soft|b9f3d6|Emerald room|rise-blur|sz=84
Wedding|Great Vibes|soft|ffffff|Anna & Leo|wipe|sz=130
Forever|Alex Brush|soft|fff3ee|forever|wipe|sz=130
Save the date|Parisienne|soft|ffffff|Save the date|wipe|sz=104
Love letter|Allura|soft|ffe3ea|With love|wipe|sz=130
Signature|Homemade Apple|soft|ffffff|Signature|wipe|sz=84
Gold foil|Great Vibes|grad|fff5cc,c7952c|Celebrate|wipe|sz=128
Silver foil|Parisienne|grad|ffffff,9aa5b1|Elegance|wipe|sz=116
Perfume|Josefin Sans|soft|ffffff|PERFUME|letters-fade|caps sp=40 sz=62
Minimal|Raleway|soft|ffffff|minimal|blur|lower sp=20 sz=70
Studio|Montserrat|soft|ffffff|STUDIO|letters-fade|caps sp=50 sz=56
` },
  { id: 'hand', name: 'Handwritten', rows: `
Quick note|Caveat|soft|ffffff|quick note|wipe|b sz=120
Marker|Permanent Marker|soft|ffffff|Marker|wipe
Red pen|Covered By Your Grace|soft|ff4b4b|see me!|wipe|sz=120
Blue pen|Kalam|soft|8ec5ff|homework|typewriter|b sz=96
Pencil|Reenie Beanie|soft|f2f2f2|pencil it in|wipe|sz=136
Classroom|Patrick Hand|soft|ffffff|Lesson one|typewriter|sz=104
Diary|Nothing You Could Do|soft|fff6e9|dear diary|wipe|sz=92
Postcard|Homemade Apple|soft|ffffff|wish you were here|wipe|sz=60
Field notes|Rock Salt|soft|fdf3d8|field notes|wipe|sz=64
Doodle pad|Gloria Hallelujah|soft|ffffff|doodle pad|typewriter|sz=78
Lemonade|Indie Flower|line|fff176,5d4037|lemonade|bounce|sz=108
Summer camp|Caveat Brush|line|ffffff,2d6a4f|summer camp|pop|sz=100
Brush stroke|Kaushan Script|soft|ffffff|Brush stroke|wipe|sz=96
Travel log|Sedgwick Ave Display|soft|ffffff|travel log|wipe|sz=96
Vlog|Pacifico|soft|ffffff|my vlog|wipe
Coffee run|Satisfy|soft|ffe9d1|coffee run|wipe|sz=108
Bakery|Cookie|soft|fff1f1|Bakery|wipe|sz=128
Fall days|Dancing Script|soft|ffd8a8|fall days|wipe|b sz=112
Lipstick|Damion|soft|ff5c8a|xoxo|wipe|sz=128
Finger paint|Finger Paint|line|7ae7ff,08415c|paint day|bounce|sz=84
Shadow note|Shadows Into Light Two|soft|ffffff|a little note|typewriter|sz=100
Chalk menu|Cabin Sketch|soft|f4f4ee|Today's menu|letters-fade|b sz=80
Tag|Knewave|gradline|f9f871,ff5f6d,240046|street|whip-right|sz=104
Spray|Rubik Spray Paint|soft|ff3df2|SPRAY|zoom-blur|caps
` },
  { id: 'tech', name: 'Tech', rows: `
Dashboard|Space Grotesk|soft|ffffff|Dashboard|rise|b
Code|JetBrains Mono|box|a6e3a1,11111b|npm run dev|typewriter|b sz=54
Prompt|Google Sans Code|box|ffffff,1f2937|ask me anything|typewriter|b sz=52
Command line|Space Mono|soft|9efc8b|$ deploy|typewriter|b sz=80
Keynote|Inter|grad|ffffff,a7b3c5|One more thing|rise-blur|b sz=80
Product|Manrope|side|ffffff,9ad0ff|Meet the new one|rise-blur|b sz=70
Unboxing|Sora|soft|ffffff|Unboxing|zoom-blur|b
Robot|Audiowide|line|ffffff,0b7285|ROBOT|glitch|caps
Circuit|Orbitron|line|c5f6fa,0b3b45|CIRCUIT|zoom-blur|caps b sz=72
Spaceship|Michroma|soft|ffffff|SPACESHIP|letters-fade|caps sp=10 sz=56
Cyber|Rubik Glitch|soft|ffffff|CYBER|glitch|caps
Cyber red|Rubik Glitch|hard|00fff0,ff003c|ERROR|glitch|caps
Data|Space Mono|lines|0b0f14,7cf5ff|42% faster|typewriter|b sz=66
Startup|Hanken Grotesk|soft|ffffff|we built this|rise|b sz=84
App store|Lexend|pill|ffffff,2563eb|Get the app|pop|b sz=54
Changelog|DM Sans|glass|ffffff,0f172a|What's new|fade|b sz=66
Esports|Russo One|gradblock|ffffff,ff4655,2b0a10|ESPORTS|slide-right|caps
Victory|Black Ops One|gradline|fff6a9,ffb000,3b2100|VICTORY|zoom-out|caps
Defeat|Black Ops One|gradline|ffffff,ff3b3b,3b0000|DEFEAT|zoom-out|caps
Boss fight|Metal Mania|heavy|ff5252,1a0000|BOSS FIGHT|stamp|caps sz=88
Respawn|Pixelify Sans|tower|b9fbc0,2d6a4f|respawn|bounce-up|b sz=96
Speedrun|Racing Sans One|gradline|ffffff,00d4ff,001d3d|SPEEDRUN|whip-right|caps
` },
  { id: 'spooky', name: 'Dark', rows: `
Haunted|Creepster|soft|ff7a00|Haunted|zoom-blur|sz=112
Slime|Creepster|line|a8ff3e,143601|slime|drop|sz=112
Blood moon|Nosifer|soft|ff1a1a|BLOOD|drop|sz=70
Zombie|Butcherman|soft|c7f9a5|ZOMBIE|stamp|caps sz=96
Eaten|Eater|soft|e0aaff|eaten|drop|sz=92
Graveyard|New Rocker|soft|e5e5e5|Graveyard|blur|sz=92
Metal|Metal Mania|gradline|ffffff,8d99ae,111111|METAL|stamp|caps sz=104
Gothic|UnifrakturMaguntia|soft|ffffff|Gothic|blur|sz=116
Gothic gold|UnifrakturMaguntia|grad|fff0c2,b8862b|Kingdom|blur|sz=112
Pirate|Pirata One|soft|ffe8c2|Pirate|swing|sz=120
Treasure|Pirata One|gradline|fff0a5,d98e04,2b1700|Treasure|swing|sz=112
Sinister|Special Elite|soft|ff4d4d|don't look|typewriter
Distress|Rubik Dirt|soft|ffffff|DISTRESS|stamp|caps
Dusty road|Rubik Dirt|soft|f2c57c|DUSTY|stamp|caps
Scribbled|Rubik Scribble|soft|ffffff|SCRIBBLE|stamp|caps
Candle wax|Emilys Candy|glow|fff1c9,ff7a00|boo!|rise|sz=112
Witching hour|Mystery Quest|glow|f3dcff,8a2be2|witching hour|blur|sz=88
Thriller|Bebas Neue|soft|ff2a2a|THRILLER|zoom-blur|sp=14 sz=116
Trailer|Cinzel|soft|dfe7ef|THIS WINTER|blur|b sp=22 sz=62
Noir|Limelight|soft|ffffff|Noir|zoom-blur|sz=110
` },
  { id: 'season', name: 'Occasions', rows: `
Birthday|Titan One|graddouble|fff27a,ff5fa2,ffffff,7b2ff7|Happy birthday|bounce|sz=66
Party time|Chewy|double|ffffff,ff2e93,ffe14d|party time|bounce|sz=100
New year|Limelight|grad|fff8dc,d4a017|Happy New Year|letters-fade|sz=70
Fireworks|Monoton|side|ffe14d,ff3d81|2027|zoom-blur|sz=100
Valentine|Pacifico|line|ffffff,e5194e|be mine|pop
Sweetheart|Great Vibes|glow|ffffff,ff4d7e|sweetheart|wipe|sz=112
Easter|Emilys Candy|line|fff3b0,8e5bd0|Easter|bounce|sz=108
Spring|Lobster|line|ffffff,43aa8b|spring|swing|sz=108
Beach day|Shrikhand|gradblock|fff3a0,ff9a3c,00798c|Beach day|swing|sz=84
Summer sale|Luckiest Guy|gradblock|ffffff,ffe600,ff5400,b32d00|SUMMER|bounce-up
Back to school|Cabin Sketch|soft|ffe66d|Back to school|typewriter|b sz=72
Harvest|Chewy|tower|ffb84d,7a2e0e|Harvest|bounce-up|sz=110
Halloween|Creepster|gradline|ffcc00,ff5400,1a0033|Halloween|zoom-blur|sz=100
Thankful|Kaushan Script|soft|ffd9a0|thankful|wipe|sz=108
Snow day|Rubik Bubbles|line|ffffff,4aa3df|snow day|rise|sz=84
Christmas|Mr Dafoe|heavy|ffffff,b80c26|Merry Christmas|wipe|sz=88
Evergreen|Great Vibes|grad|f2ffe9,3f9b5b|Season's greetings|wipe|sz=88
Diwali|Yeseva One|glow|fff2c4,ff8c1a|Happy Diwali|letters-fade|sz=80
Eid|Marcellus|grad|fffbe0,3fb68b|Eid Mubarak|letters-fade|sz=80
Holi|Rubik Bubbles|gradline|ffef5c,ff3d9a,4a148c|Happy Holi|bounce|sz=76
Lunar New Year|Dela Gothic One|gradline|fff2a8,ffb300,a30000|LUNAR|zoom-out|caps
Graduation|Alfa Slab One|gradline|ffffff,ffd166,14213d|Class of '27|stamp|sz=80
Baby shower|Fredoka|double|ffffff,7cc6fe,fff0c2|oh baby|bounce|b sz=104
Congrats|Lobster|graddouble|fffbd6,ffc400,8a4b00,ffffff|Congrats!|pop|sz=100
` },
  { id: 'spoken', name: 'Word by word', rows: `
Creator|Montserrat Black|line|ffffff,000000|this is how you start|pop|caps sz=66 hl=ffe600
Creator green|Montserrat Black|line|ffffff,000000|this is how you start|pop|caps sz=66 hl=39ff14
Creator box|Poppins Black|soft|ffffff|say it like this|pop|sz=62 hl=ff2e63 m=box ht=ffffff
Creator purple|Poppins Black|soft|ffffff|say it like this|pop|sz=62 hl=7b2ff7 m=box ht=ffffff
Big energy|Anton|line|ffffff,000000|do not skip this|pop|caps sz=88 hl=ffd60a m=pop
Big red|Anton|line|ffffff,000000|do not skip this|pop|caps sz=88 hl=ff3b30 m=pop
Comic voice|Bangers|line|ffffff,111111|wait for the end|pop|sz=88 hl=ffe600 m=pop
Bubbly|Lilita One|line|ffffff,111111|come cook with me|pop|sz=78 hl=ff8ad8 m=pop
Round talk|Fredoka|line|ffffff,1b1b1b|tell me about it|pop|b sz=74 hl=5ce1ff
Podcast|Inter Black|soft|ffffff|here is the thing|fade|sz=60 hl=ffffff m=dim
Interview words|DM Sans|glass|ffffff,000000|here is the thing|fade|b sz=56 hl=ffd60a
Sing along|Outfit|line|ffffff,1a1a2e|follow the words|fade|b sz=72 hl=00e5ff m=fill
Sing along pink|Outfit|line|ffffff,2e0a24|follow the words|fade|b sz=72 hl=ff5fd2 m=fill
Storyteller|Playfair Display|soft|ffffff|once upon a time|fade|b sz=70 hl=ffd9a0
Quote words|Instrument Serif|soft|ffffff|say less, mean more|fade|sz=84 hl=ffffff m=dim
Handwritten words|Caveat|soft|ffffff|a note to myself|fade|b sz=96 hl=ffe14d
Workout|Teko|line|ffffff,111111|three more reps|pop|caps b sz=104 hl=ff5400 m=pop
Game chat|Russo One|line|ffffff,0b132b|behind you right now|pop|sz=66 hl=39ff14
News words|Oswald|box|ffffff,111111|what we know so far|wipe|b sz=60 r=4 hl=ff3b30 m=box ht=ffffff
Teacher|Lexend|roundlines|1c1c1c,ffffff|step by step|fade|b sz=58 hl=ffe14d m=box ht=1c1c1c
Retro words|Bungee|hard|ffffff,ff006e|turn it up|pop|sz=64 hl=ffee32
Code words|JetBrains Mono|box|d4d4d4,0d1117|learn to code|typewriter|b sz=52 hl=58a6ff m=fill
` },
];
