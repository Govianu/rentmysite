/* Small businesses to start with, sized to the owner's plot: car parking, one-day events, and a hoarding (main road)
   or photo and film shoots. Shared by the front page, the investment page, the owner's feasibility report and the
   WhatsApp assistant, so every place shows the same figures.

   The message: the investment to start is small, the money comes back fast, and it earns far more than plain rent.
   All figures are indicative (Bengaluru, before a survey) – the rates below are the only place to change them.
   Owner's share = site profit (revenue after about 45% running costs) x 50% when they invest, 25% when our
   investing partner does. */
(function (root) {
  var COSTS = 0.45, SELF = 0.5, PARTNER = 0.25;
  var ROAD = { main: 1, inner: 0.75, outskirts: 0.55 };
  var RATES = {
    // Set so a 60×40 ft main-road plot earns the owner about ₹50,000 a month at 50% (Govianu's figures, 3 Dec 2026)
    sqftPerCar: 400,           // a car with room to move: 300–500 sq ft
    carPerMonth: 9000,         // pay-and-park by the hour plus monthly passes, per car space, main road (about ₹300 a day)
    // A STARTER setup, kept small on purpose (owners take fright at lakhs): more is added from the earnings, step by step
    parkingSetup: [25000, 500, 75000], // signboard, lights, a small cabin and ticketing to start: base + per car, capped

    eventsPerMonth: 6,         // one-day events: birthdays, small functions, pop-up stalls, mostly weekends
    eventFee: [[3000, 15000], [10000, 25000], [25000, 50000], [Infinity, 80000]], // [up to sq ft, ₹ per day]
    eventSetup: [30000, 1, 60000], // lights and power points (organisers bring tents and decor): base + per sq ft, capped
    hoarding: [[10000, 35000], [Infinity, 50000]], // [up to sq ft, ₹ a month]; the advertiser puts it up
    shootDays: 3, shootFee: 15000 // photo and film shoots off the main road: production houses pay per day
  };
  var band = function (list, size) { for (var i = 0; i < list.length; i++) if (size <= list[i][0]) return list[i][1]; return list[list.length - 1][1]; };
  var r100 = function (n) { return Math.round(n / 100) * 100; };
  var r1000 = function (n) { return Math.round(n / 1000) * 1000; };

  function item(key, name, how, invest, monthly) {
    var profit = monthly * (1 - COSTS), own = r100(profit * SELF);
    return { key: key, name: name, how: how, invest: r1000(invest), monthly: r100(monthly),
      own: own, partner: r100(profit * PARTNER), backMonths: invest && own ? Math.ceil(invest / own) : 0 };
  }

  // size in sq ft; road: main | inner | outskirts
  function startersFor(size, road) {
    size = Math.round(Number(size) || 0);
    if (size < 300) return null;
    road = ROAD[road] ? road : 'main';
    var f = ROAD[road], list = [];
    var cars = Math.max(1, Math.floor(size / RATES.sqftPerCar));
    list.push(item('parking', 'Car parking', cars + ' car' + (cars > 1 ? 's' : '') + ' on pay-and-park and monthly passes',
      Math.min(RATES.parkingSetup[2], RATES.parkingSetup[0] + RATES.parkingSetup[1] * cars), cars * RATES.carPerMonth * f));
    list.push(item('events', 'One-day events', 'Birthdays, small functions and pop-up stalls, about ' + RATES.eventsPerMonth + ' days a month',
      Math.min(RATES.eventSetup[2], RATES.eventSetup[0] + RATES.eventSetup[1] * size), RATES.eventsPerMonth * band(RATES.eventFee, size) * f));
    if (road === 'main') list.push(item('hoarding', 'Hoarding for brand ads', 'The advertiser puts it up and pays every month', 0, band(RATES.hoarding, size)));
    else list.push(item('shoots', 'Photo and film shoots', 'Production houses pay per day, about ' + RATES.shootDays + ' days a month', 0, RATES.shootDays * RATES.shootFee * f));
    var invest = 0, own = 0, partner = 0;
    list.forEach(function (x) { invest += x.invest; own += x.own; partner += x.partner; });
    return { size: size, road: road, items: list, invest: invest, own: own, partner: partner,
      backMonths: own ? Math.ceil(invest / own) : 0, returnPct: invest ? Math.round(own * 12 / invest * 100) : 0 };
  }

  // ₹ in words people use: ₹4,100 · ₹1.9 lakh
  function money(n) { n = Math.round(n); return n >= 100000 ? '₹' + (n / 100000).toFixed(1).replace(/\.0$/, '') + ' lakh' : '₹' + n.toLocaleString('en-IN'); }
  function months(m) {
    if (!m || m <= 0) return '';
    if (m < 12) return 'about ' + m + ' month' + (m > 1 ? 's' : '');
    var y = m < 24 ? Math.round(m / 6) / 2 : Math.round(m / 12);
    return 'about ' + y + (y === 1 ? ' year' : ' years');
  }

  var API = { startersFor: startersFor, money: money, months: months, RATES: RATES };
  if (typeof module === 'object' && module.exports) module.exports = API; else root.RMS_STARTERS = API;
})(this);
