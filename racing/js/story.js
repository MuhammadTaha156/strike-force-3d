// STORY mode: missions in Port Velocity, plus the time-of-day presets of the city.
// Step types (run by citymode.js):
//   talk {lines}            dialogue box, the game waits      say {who, text}   subtitle while driving
//   goto {to, text, time}   drive to a place and stop          refuel            fill up at the pump
//   pickup {at, who, text}  a passenger waits at the curb      drop              the passenger gets out
//   cargo                   fragile parcel (crashes damage it) comfort {limit}   smooth ride, speed limit (km/h)
//   wanted {stars}          police chase starts                escape {text}     lose the police
//   chase {car, text, time} ram a car until it breaks down     race {route, rivals} checkpoint race, finish 1st
//   park {at, text, time}   park exactly in a marked bay

export const PEOPLE = {
  MAX: { name: 'Max', color: '#ffcf3f', role: 'Garage owner' },
  NINA: { name: 'Nina', color: '#35a8ff', role: 'Courier boss' },
  RICO: { name: 'Rico', color: '#ff3b30', role: 'Night Kings leader' },
  DIAZ: { name: 'Officer Diaz', color: '#9aa8ff', role: 'Police' },
  JENSEN: { name: 'Mr. Jensen', color: '#35ff6a', role: 'Passenger' },
  PATEL: { name: 'Ms. Patel', color: '#ff8ad8', role: 'VIP passenger' },
};

// race routes: corners of the course on the street grid (x, z); the last point is the finish
const DOWNTOWN = [[-150, 90], [0, 90], [0, -90], [180, -90], [180, 90], [90, 90]];
const GRAND = [[-180, 90], [-180, -180], [90, -180], [90, -90], [270, -90], [270, 180], [0, 180], [0, 90], [-90, 90]];

export const STORY = [
  {
    title: 'New in Town', time: 'day', reward: 500, start: 'STATION',
    desc: 'Max left you his car at the station. Fill it up and bring it to his garage.',
    steps: [
      { do: 'talk', lines: [['MAX', "Hey kid, welcome to Port Velocity! I'm Max, I knew your uncle."], ['MAX', "That red beauty is the last thing my garage owns. It's yours to drive now."], ['MAX', "She's almost out of fuel. Fill her up at the gas station first."]] },
      { do: 'goto', to: 'GAS', text: 'Drive to the GAS STATION and stop at the pump' },
      { do: 'refuel' },
      { do: 'say', who: 'MAX', text: 'Good. Now bring her home. Mind the red lights, the cops here are strict.' },
      { do: 'goto', to: 'GARAGE', text: "Drive to MAX'S GARAGE" },
      { do: 'talk', lines: [['MAX', 'Not bad at all! Here is the truth: the garage owes the bank a lot of money.'], ['MAX', 'My friend Nina runs a courier and taxi company. I told her you are her new driver.']] },
    ],
  },
  {
    title: 'Special Delivery', time: 'day', reward: 800, start: 'GARAGE',
    desc: 'Nina has a fragile parcel for the harbor. Fast, but no crashes.',
    steps: [
      { do: 'talk', lines: [['NINA', 'So you are the new driver. Max says you are good. Show me.'], ['NINA', 'A parcel is waiting at the Market. Take it to the Harbor Office.'], ['NINA', 'It is fragile and the office closes soon. Be quick and do not crash!']] },
      { do: 'goto', to: 'MARKET', text: 'Pick up the parcel at the MARKET' },
      { do: 'cargo' },
      { do: 'say', who: 'NINA', text: 'Got it? Go, go, go!' },
      { do: 'goto', to: 'HARBOR', text: 'Deliver the parcel to the HARBOR OFFICE', time: 105 },
      { do: 'talk', lines: [['NINA', 'Perfect delivery, not a scratch. You are hired!']] },
    ],
  },
  {
    title: 'Taxi Trouble', time: 'day', reward: 900, start: 'GARAGE',
    desc: 'A rock star is late for his own concert. Get him to the stadium in time.',
    steps: [
      { do: 'talk', lines: [['NINA', 'One of my taxi drivers is sick. A client is waiting at the Grand Hotel.'], ['NINA', 'Pick him up and take him where he wants to go.']] },
      { do: 'pickup', at: 'HOTEL', who: 'JENSEN', text: 'Pick up Mr. Jensen at the GRAND HOTEL' },
      { do: 'talk', lines: [['JENSEN', 'To the Stadium, and step on it! My band goes on stage in a minute and a half!']] },
      { do: 'goto', to: 'STADIUM', text: 'Take Mr. Jensen to the STADIUM', time: 95 },
      { do: 'drop' },
      { do: 'talk', lines: [['JENSEN', 'Just in time! You are a legend. Keep the change!']] },
    ],
  },
  {
    title: 'Night Kings', time: 'sunset', reward: 1200, start: 'PARKING',
    desc: 'The street racers of the Night Kings want to see what you can do.',
    steps: [
      { do: 'talk', lines: [['RICO', 'So you are the new driver everybody talks about.'], ['RICO', 'We are the Night Kings. We race for respect, not for money.'], ['RICO', 'Beat my crew through downtown and you are one of us.']] },
      { do: 'race', route: DOWNTOWN, rivals: [{ name: 'Viper', color: 0x18a558, skill: 0.3 }, { name: 'Blaze', color: 0xff6a00, skill: 0.36 }], text: 'Win the race through DOWNTOWN' },
      { do: 'talk', lines: [['RICO', 'Ha! You are fast. Welcome to the Night Kings, rookie.']] },
    ],
  },
  {
    title: 'Hot Wheels', time: 'night', reward: 1000, start: 'GARAGE',
    desc: 'Rico asks for a small favour at the docks. What could go wrong?',
    steps: [
      { do: 'talk', lines: [['RICO', 'Hey, friend. I need a small favour.'], ['RICO', 'Pick up a package at the docks and bring it to the garage. Easy money.']] },
      { do: 'goto', to: 'DOCKS', text: 'Pick up the package at THE DOCKS' },
      { do: 'talk', lines: [['DIAZ', 'Police! That package is stolen. Stop the car, now!'], ['MAX', 'Rico set you up! Lose the cops, then come back to the garage!']] },
      { do: 'wanted', stars: 2 },
      { do: 'escape', text: 'Lose the POLICE (get out of their sight)' },
      { do: 'goto', to: 'GARAGE', text: "Hide at MAX'S GARAGE" },
      { do: 'talk', lines: [['MAX', 'That was close. Rico used you, kid. We will deal with him.']] },
    ],
  },
  {
    title: 'Payback', time: 'day', reward: 1500, start: 'GARAGE',
    desc: 'Rico stole Max\'s second car. Hunt him down and ram him until he stops.',
    steps: [
      { do: 'talk', lines: [['MAX', 'Rico just drove off with my other car!'], ['MAX', 'He is somewhere downtown. Ram him until his car breaks down. Officer Diaz is waiting for him.']] },
      { do: 'chase', car: { name: 'Rico', color: 0x161616 }, text: 'Stop RICO: ram his car', time: 150 },
      { do: 'talk', lines: [['DIAZ', 'We will take it from here. Nice driving, citizen.'], ['MAX', 'And that is my car back. Thank you, kid!']] },
    ],
  },
  {
    title: 'VIP Service', time: 'sunset', reward: 1500, start: 'GARAGE',
    desc: 'The mayor\'s guest needs a smooth, slow ride and a perfect parking job.',
    steps: [
      { do: 'talk', lines: [['NINA', 'Big job! The mayor\'s guest just arrived at Central Station.'], ['NINA', 'Drive her to the Grand Hotel. Slowly, under 80 km/h, and no bumps.'], ['NINA', 'Then park exactly in the VIP bay. Do not touch the cones!']] },
      { do: 'pickup', at: 'STATION', who: 'PATEL', text: 'Pick up Ms. Patel at CENTRAL STATION' },
      { do: 'comfort', limit: 80 },
      { do: 'park', at: 'VIP_BAY', text: 'Drive Ms. Patel to the GRAND HOTEL and park in the VIP BAY', time: 150 },
      { do: 'drop' },
      { do: 'talk', lines: [['PATEL', 'What a smooth ride. The mayor will hear about you!']] },
    ],
  },
  {
    title: 'King of the Streets', time: 'night', reward: 3000, start: 'PARKING',
    desc: 'The final race against Rico around the whole city. Save the garage!',
    steps: [
      { do: 'talk', lines: [['RICO', 'You beat my crew, and you cost me a car. Let us settle this.'], ['RICO', 'One race around the whole city. The winner is the King of Port Velocity.'], ['MAX', 'The prize money saves the garage. You can do it, kid!']] },
      { do: 'race', route: GRAND, rivals: [{ name: 'Rico', color: 0x161616, skill: 0.5 }, { name: 'Viper', color: 0x18a558, skill: 0.38 }, { name: 'Blaze', color: 0xff6a00, skill: 0.42 }], text: 'Win the GRAND RACE around the city' },
      { do: 'talk', lines: [['MAX', 'You did it! The garage is saved, and you are the King of the Streets!'], ['MAX', 'There is always work in Port Velocity. Free Roam is open: taxi, deliveries and more.']] },
    ],
  },
];

// city lighting presets (same format as the race levels)
export const CITY_ENV = {
  day: { hdr: 'env', exposure: 0.6, sun: { elev: 50, az: 205, color: 0xfff6ea, int: 3.0 },
    sky: { turbidity: 4, rayleigh: 1.2, cover: 0.32, cloudLit: [1, 1, 1], cloudShade: [0.6, 0.63, 0.7], hazeH: 0.06 }, fog: { color: 0xcfd5da, density: 0.0016 } },
  sunset: { hdr: 'venice_sunset_1k', exposure: 0.52, sun: { elev: 8, az: 250, color: 0xffa860, int: 2.8 },
    sky: { turbidity: 9, rayleigh: 3, cover: 0.3, cloudLit: [1, 0.7, 0.45], cloudShade: [0.45, 0.35, 0.4], hazeH: 0.1 }, fog: { color: 0xe0b48a, density: 0.0014 } },
  night: { hdr: 'moonless_golf_1k', envInt: 1.4, exposure: 1.0, night: true, sun: { elev: 35, az: 30, color: 0x8fa8ff, int: 0.3 },
    sky: { cover: 0.3, cloudLit: [0.1, 0.1, 0.14], cloudShade: [0.03, 0.03, 0.05], hazeH: 0.08 }, fog: { color: 0x0b0d16, density: 0.0017 } },
};

// FREE ROAM side jobs (start markers) and services
export const JOBS = [
  { id: 'taxi', at: 'STATION', label: 'TAXI JOB', color: '#ffcf3f', icon: 'T' },
  { id: 'delivery', at: 'MARKET', label: 'DELIVERY JOB', color: '#35a8ff', icon: 'D' },
  { id: 'parking', at: 'PARKING', label: 'PARKING CHALLENGE', color: '#35ff6a', icon: 'P' },
  { id: 'fuel', at: 'GAS', label: 'FUEL', color: '#ff8a2a', icon: 'F' },
  { id: 'repair', at: 'GARAGE', label: 'REPAIR', color: '#c8c8c8', icon: 'R' },
];
