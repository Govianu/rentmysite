/* RentMySite revenue-stream library: 100+ ways a dormant space can earn, which kinds of space each one fits, and
   how much setup it needs. One file for the homepage (window.RMS_STREAMS), the feasibility report and the WhatsApp
   assistant (require('../public/js/streams')).
   Kinds of space: site (vacant plot/land), road (main road frontage), terrace, godown, shed (factory/industrial),
   shop, office, hall, parking, house, petrol (fuel station), farm (outskirts/farm land), campus (school, trust,
   society, club), wall (boundary or building wall).
   Setup: None = the brand, operator or partner pays; Low / Medium / High = a setup investment (owner or investing partner). */
(function (root) {
  var CATS = ['Parking and mobility', 'Advertising', 'Sports and fitness', 'Food and retail', 'Events and leisure',
    'Storage and logistics', 'Energy and infrastructure', 'Work and learning', 'Services', 'Stay and green'];
  // [name, how it earns, category index, kinds, setup]
  var RAW = [
    // Parking and mobility
    ['Monthly car parking', 'Residents, shops and offices nearby pay a monthly pass per car. About 300–500 sq ft per car.', 0, 'site road parking campus shed', 'Low'],
    ['Hourly pay-and-park', 'Visitors pay by the hour with a digital ticket.', 0, 'site road parking', 'Low'],
    ['Two-wheeler parking', 'Commuters and delivery riders pay a monthly pass; fits small corners.', 0, 'site road parking shop', 'Low'],
    ['Delivery fleet parking', 'Quick-commerce and delivery fleets park and charge their bikes overnight.', 0, 'site road parking shed', 'Low'],
    ['Cab and taxi fleet parking', 'Fleet operators park cars overnight for a monthly fee.', 0, 'site parking shed farm', 'Low'],
    ['Truck and lorry parking', 'Lorries park overnight near highways and industrial areas.', 0, 'site farm shed', 'Low'],
    ['Container parking and depot', 'Logistics companies park and stack containers.', 0, 'site farm shed', 'Low'],
    ['School and staff bus parking', 'Buses park at night, on weekends and holidays.', 0, 'site campus parking', 'Low'],
    ['Valet parking for restaurants and halls', 'Nearby restaurants and wedding halls pay for overflow parking.', 0, 'site road parking', 'Low'],
    ['Used-car display yard', 'Dealers display and sell used cars on the site.', 0, 'site road', 'Low'],
    ['EV charging hub', 'A charging company installs fast chargers and shares the income.', 0, 'site road parking petrol', 'None'],
    ['EV battery swap station', 'A small kiosk where electric scooters swap batteries.', 0, 'road shop petrol parking', 'None'],
    ['Bike and scooter rental dock', 'Rental companies park their bikes and pay per slot.', 0, 'road campus parking', 'Low'],
    ['Driving school practice track', 'Driving schools rent the space for lessons and tests.', 0, 'site farm campus', 'Low'],
    ['Car wash and detailing', 'An operator runs washing bays and shares the income.', 0, 'road site petrol parking', 'Medium'],
    ['Tyre and quick-service bay', 'Puncture, tyre and oil-change service for passing vehicles.', 0, 'road petrol shop', 'Low'],
    // Advertising
    ['Hoarding or billboard', 'Advertisers pay every month. A 20 ft hoarding costs about ₹2 lakh to put up.', 1, 'road site terrace petrol', 'Low'],
    ['LED screen advertising', 'A digital screen sells ad slots to many brands.', 1, 'road terrace petrol', 'High'],
    ['Wall branding', 'Brands paint or wrap your boundary or building wall.', 1, 'wall road shed campus', 'None'],
    ['RentMySite board on the site', 'We send the banner and ₹2,000 to put it up, so brands notice the site.', 1, 'road site wall', 'None'],
    ['Rooftop name sign', 'A brand puts its sign on your roof, seen from the road.', 1, 'terrace', 'None'],
    ['Brand sampling and activation stalls', 'Brands pay per day to meet people at your site.', 1, 'road campus office petrol', 'None'],
    // Sports and fitness
    ['Pickleball courts', 'About ₹20 lakh with the site ready can bring about ₹1.5 lakh a month.', 2, 'site terrace campus shed', 'High'],
    ['Padel courts', 'Fast-growing racket sport; players pay per hour.', 2, 'site terrace campus', 'High'],
    ['Box cricket', 'Netted cricket box rented by the hour, busiest in the evenings.', 2, 'site terrace campus', 'Medium'],
    ['Football turf (5-a-side)', 'An artificial turf rented by the hour.', 2, 'site campus', 'High'],
    ['Indoor badminton courts', 'Courts inside a shed or hall, booked by the hour and by academies.', 2, 'shed hall godown', 'High'],
    ['Basketball half-court', 'Hourly bookings and coaching camps.', 2, 'site terrace campus', 'Medium'],
    ['Cricket nets and academy', 'Coaches run batches every morning and evening.', 2, 'site campus farm', 'Medium'],
    ['Skating rink', 'Coaching batches for children.', 2, 'site campus', 'Medium'],
    ['Open-air gym', 'Members pay monthly for outdoor fitness and calisthenics.', 2, 'site terrace campus', 'Low'],
    ['Yoga and fitness classes', 'Trainers rent the space by the hour, mornings and evenings.', 2, 'terrace hall campus office', 'None'],
    ['Dance and martial arts studio', 'Instructors run classes for children and adults.', 2, 'hall shop office house', 'Low'],
    ['Go-karting track', 'A karting operator runs races on weekends.', 2, 'farm site', 'High'],
    ['Archery and air-gun range', 'A small range for clubs and weekend visitors.', 2, 'shed farm site', 'Medium'],
    ['Kids play and trampoline park', 'Families pay per hour; birthday parties on weekends.', 2, 'shed hall site', 'Medium'],
    ['Rooftop mini golf', 'A putting course for evenings and parties.', 2, 'terrace', 'Medium'],
    // Food and retail
    ['Food truck park', 'Food trucks pay a daily or monthly slot fee.', 3, 'site road', 'Low'],
    ['Food kiosk court', 'Several food brands share seating; each pays rent or a share.', 3, 'road site petrol', 'Medium'],
    ['Drive-through café or QSR', 'A food brand builds a drive-through outlet.', 3, 'road petrol', 'None'],
    ['Tea and coffee kiosk', 'A small kiosk with steady daily sales.', 3, 'road petrol campus office shop', 'Low'],
    ['Café at a petrol station', 'Drivers stop for coffee and snacks.', 3, 'petrol', 'Medium'],
    ['Rooftop café or restaurant', 'Evening dining with a view.', 3, 'terrace', 'High'],
    ['Cloud kitchen', 'Delivery-only kitchens rent the space.', 3, 'shop godown house shed', 'Medium'],
    ['Dark store', 'A quick-commerce company stocks groceries for 10-minute delivery.', 3, 'godown shop shed', 'None'],
    ['Convenience store', 'A mini-mart for the neighbourhood or travellers.', 3, 'shop petrol road', 'Medium'],
    ['Vegetable and fruit market', 'Vendors pay a daily slot fee every morning or evening.', 3, 'site road campus', 'Low'],
    ['Weekend flea market', 'Vendors pay per stall on weekends.', 3, 'site campus hall parking', 'Low'],
    ['Farmers\' market', 'Farmers sell directly to city buyers once a week.', 3, 'site campus farm', 'Low'],
    ['Pop-up brand stores', 'Brands open short stores for a few weeks.', 3, 'shop road site', 'Low'],
    ['Vending machines', 'Snack and drink machines; the operator pays rent or a share.', 3, 'office campus petrol hall shop', 'None'],
    ['Festival stalls', 'Seasonal stalls for Diwali, Ganesha, Christmas and more.', 3, 'site road shop', 'Low'],
    ['Plant nursery shop', 'Plants, pots and garden supplies.', 3, 'site road terrace farm', 'Low'],
    ['Showroom display space', 'Brands display cars, tiles or furniture.', 3, 'shop road site', 'None'],
    // Events and leisure
    ['Weekend events and concerts', 'Organisers pay per event.', 4, 'site terrace campus hall', 'Low'],
    ['Wedding and reception lawn', 'Wedding planners book the lawn for functions.', 4, 'site farm campus', 'Medium'],
    ['Birthday and private parties', 'Families book by the evening.', 4, 'terrace hall house', 'Low'],
    ['Corporate offsites', 'Companies book team days and offsites.', 4, 'farm campus hall', 'Low'],
    ['Exhibitions and expos', 'Organisers rent the space by the day.', 4, 'hall shed site', 'Low'],
    ['Film, photo and ad shoots', 'Production houses pay per shoot day.', 4, 'house terrace shed farm godown', 'None'],
    ['Open-air cinema', 'Screenings on weekend evenings.', 4, 'terrace site campus', 'Medium'],
    ['Fairs and amusement rides', 'Seasonal fairs and rides pay for the site.', 4, 'site', 'None'],
    ['Gaming and esports lounge', 'Players pay by the hour.', 4, 'shop hall office', 'Medium'],
    ['Pet park and dog training', 'Pet owners pay per visit or monthly.', 4, 'site campus terrace', 'Low'],
    ['Art and craft workshops', 'Hosts rent the space for workshops.', 4, 'hall house office terrace', 'None'],
    ['Festival and community gatherings', 'Pandals and community events pay for the days they use.', 4, 'site campus hall', 'None'],
    // Storage and logistics
    ['Self-storage units', 'People and shops rent lockable units monthly.', 5, 'godown shed house', 'Medium'],
    ['Seasonal stock storage', 'Online sellers store festival stock for a few months.', 5, 'godown shed', 'Low'],
    ['E-commerce warehouse', 'Racks for online sellers and their orders.', 5, 'godown shed', 'Medium'],
    ['Construction material yard', 'Builders nearby store sand, steel and materials.', 5, 'site farm', 'Low'],
    ['Site office for nearby construction', 'Builders rent space for offices and storage during a project.', 5, 'site', 'Low'],
    ['Cold storage', 'Farm produce and food companies store goods cold.', 5, 'godown shed', 'High'],
    ['Document and archive storage', 'Companies store files and records.', 5, 'godown office house', 'Low'],
    ['Last-mile delivery hub', 'Courier companies sort parcels for the area.', 5, 'godown shed shop parking', 'Low'],
    ['Equipment and machinery parking', 'Contractors park machines between jobs.', 5, 'site farm shed', 'Low'],
    ['Household goods storage', 'Families store furniture while moving.', 5, 'godown house shed', 'Low'],
    ['Godown for traders', 'Traders and distributors stock goods monthly.', 5, 'godown shed shop', 'Low'],
    // Energy and infrastructure
    ['Rooftop solar lease', 'A solar company puts panels on the roof and pays rent.', 6, 'terrace shed godown', 'None'],
    ['Solar farm', 'Ground-mounted panels on a long lease.', 6, 'farm site', 'None'],
    ['Telecom tower or small cell', 'A tower company pays rent for years.', 6, 'terrace site road', 'None'],
    ['ATM kiosk', 'A bank pays rent for an ATM.', 6, 'road shop petrol', 'None'],
    ['Water ATM', 'Clean drinking water sold by the litre.', 6, 'road campus site', 'Low'],
    ['Battery energy storage', 'A power company places batteries on the site.', 6, 'site shed', 'None'],
    ['Micro data centre', 'A tech company rents a secure room for servers.', 6, 'shed godown', 'None'],
    ['Water tanker filling point', 'Borewell water supplied to tankers.', 6, 'site farm', 'Low'],
    // Work and learning
    ['Co-working desks', 'Freelancers and small teams rent desks monthly.', 7, 'office shop house', 'Low'],
    ['Spare office seats', 'A company nearby rents your empty desks.', 7, 'office', 'None'],
    ['Night-shift office use', 'A night team uses the desks after you leave.', 7, 'office', 'None'],
    ['Coaching and training classes', 'Teachers and trainers rent rooms by the hour.', 7, 'office hall campus house', 'Low'],
    ['Skill training centre', 'Vocational courses rent the space.', 7, 'shed hall campus', 'Low'],
    ['Tuition centre after hours', 'Tutors use classrooms after school.', 7, 'campus office house', 'None'],
    ['Exam and interview hall', 'Hired by the day for exams and walk-ins.', 7, 'hall campus office', 'None'],
    ['Podcast and content studio', 'Creators book by the hour.', 7, 'house office shop', 'Low'],
    // Services
    ['Weekend clinics and health camps', 'Doctors and labs rent rooms on set days.', 8, 'hall campus shop', 'None'],
    ['Laundry unit', 'A laundry service runs from the space.', 8, 'shop house godown', 'Low'],
    ['Mobile and appliance service centre', 'Repair shops rent a small unit.', 8, 'shop road', 'Low'],
    ['Salon chair rental', 'Stylists rent chairs by the day or month.', 8, 'shop house', 'Low'],
    ['Pet boarding and day care', 'Pet owners pay per day.', 8, 'house farm site', 'Low'],
    // Stay and green
    ['Cottages and glamping (NomadLivings)', 'Weekend stays run by our cottage partner.', 9, 'farm', 'High'],
    ['Farm stay', 'City families book weekend getaways.', 9, 'farm house', 'Medium'],
    ['Paying guest and staff housing', 'Monthly rooms for students and workers.', 9, 'house', 'Low'],
    ['Homestay rooms', 'Short stays for travellers.', 9, 'house', 'Low'],
    ['Terrace and urban farming', 'Grow vegetables for nearby buyers or a partner.', 9, 'terrace site', 'Low'],
    ['Mushroom and hydroponic farming', 'Indoor farming in a shed or godown.', 9, 'godown shed terrace', 'Medium'],
    ['Wholesale plant nursery', 'Growers rent land to raise plants.', 9, 'farm site', 'Low'],
    ['Adventure and horse-riding park', 'Weekend visitors and schools pay per activity.', 9, 'farm', 'High']
  ];
  var STREAMS = RAW.map(function (r, i) { return { id: i + 1, name: r[0], how: r[1], cat: CATS[r[2]], c: r[2], kinds: r[3].split(' '), setup: r[4] }; });

  // What kind of space the owner described, from their own words
  var WORDS = [
    [/petrol|fuel|bunk|pump|gas station/, 'petrol'],
    [/terrace|roof/, 'terrace'],
    [/godown|warehouse|go-?down|storage/, 'godown'],
    [/shed|factory|industr|plant|workshop|kiadb|unit/, 'shed'],
    [/shop|showroom|store|commercial|retail|complex/, 'shop'],
    [/office|seat|desk|cowork|it park/, 'office'],
    [/hall|banquet|auditorium|kalyana|mantap|marriage|convention|clubhouse/, 'hall'],
    [/parking|basement/, 'parking'],
    [/house|villa|home|bungalow|flat|apartment|\bpg\b/, 'house'],
    [/farm|agri|acre|outskirt|village|gunta|estate|resort/, 'farm'],
    [/school|college|campus|trust|society|temple|church|mosque|club|institut|ground/, 'campus'],
    [/wall|compound/, 'wall'],
    [/main road|highway|corner|junction|frontage|ring road|nh ?\d|sh ?\d|busy road/, 'road'],
    [/plot|site|land|vacant|empty|open|bare/, 'site']
  ];
  function kindsFor(text) {
    var t = String(text || '').toLowerCase(), out = [];
    WORDS.forEach(function (w) { if (w[0].test(t) && out.indexOf(w[1]) < 0) out.push(w[1]); });
    if (!out.length || (out.length === 1 && out[0] === 'road')) out.push('site');
    return out;
  }
  // The standard space type the estimate and the report use
  var TYPES = { site: 'Vacant site or open space', road: 'Vacant site or open space', farm: 'Vacant site or open space', petrol: 'Vacant site or open space',
    wall: 'Vacant site or open space', terrace: 'Terrace or rooftop', godown: 'Godown or warehouse', shed: 'Closed shed or factory',
    campus: 'Institutional or society campus', shop: 'Shop or showroom', office: 'Spare office seats', hall: 'Hall or event space',
    parking: 'Parking area', house: 'Vacant house' };
  var STANDARD = ['Vacant site or open space', 'Terrace or rooftop', 'Godown or warehouse', 'Closed shed or factory', 'Institutional or society campus',
    'Shop or showroom', 'Spare office seats', 'Hall or event space', 'Parking area', 'Vacant house', 'Other'];
  function typeFor(text) {
    var t = String(text || '').trim();
    for (var i = 0; i < STANDARD.length; i++) if (STANDARD[i].toLowerCase() === t.toLowerCase()) return STANDARD[i];
    if (!t) return '';
    var k = kindsFor(t).filter(function (x) { return x !== 'road'; })[0] || 'site';
    return TYPES[k];
  }
  // Streams that fit the space, most matching first, mixed across categories so parking, ads, sports, food… all show
  function forText(text, opts) {
    var kinds = kindsFor(text), road = kinds.indexOf('road') > -1 || (opts && opts.road === 'main');
    if (road && kinds.indexOf('road') < 0) kinds.push('road');
    var fit = STREAMS.map(function (s) {
      var n = s.kinds.filter(function (k) { return kinds.indexOf(k) > -1; }).length;
      return { s: s, n: n };
    }).filter(function (x) { return x.n > 0 && (road || x.s.kinds.join() !== 'road'); });
    var byCat = CATS.map(function (_, c) { return fit.filter(function (x) { return x.s.c === c; }).sort(function (a, b) { return b.n - a.n || a.s.id - b.s.id; }); });
    var out = [], more = true;
    for (var round = 0; more; round++) {
      more = false;
      byCat.forEach(function (list) { if (list[round]) { out.push(list[round].s); more = true; } });
    }
    return out;
  }
  // "60x40", "60 × 40 ft", "2400 sq ft", "1 acre", "10 guntas" -> sq ft
  function sizeFrom(text) {
    var t = String(text || '').toLowerCase().replace(/,/g, ''), m;
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*(?:ft|feet)?\s*[x×*]\s*(\d+(?:\.\d+)?)/))) return Math.round(m[1] * m[2]);
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*(?:sq\.?\s*ft|sqft|square\s*f(?:ee|oo)t|sft)/))) return Math.round(+m[1]);
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*acres?/))) return Math.round(m[1] * 43560);
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*guntas?/))) return Math.round(m[1] * 1089);
    return 0;
  }
  // Car parking: about 300–500 sq ft per car (with the driveway)
  function cars(sqft) { return sqft ? [Math.floor(sqft / 500), Math.floor(sqft / 300)] : null; }

  var API = { CATS: CATS, STREAMS: STREAMS, kindsFor: kindsFor, typeFor: typeFor, forText: forText, sizeFrom: sizeFrom, cars: cars, STANDARD: STANDARD };
  if (typeof module === 'object' && module.exports) module.exports = API; else root.RMS_STREAMS = API;
})(this);
