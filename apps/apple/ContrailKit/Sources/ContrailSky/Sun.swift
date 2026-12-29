import Foundation

/// How high the sun stands, in degrees as it is seen, and how far it has gone since it was highest: negative in the
/// morning, and 180 at midnight. This is `bearing.js` of the home screen of the receiver for Linux, as far as finished
/// pictures need it.
public struct Sun: Equatable, Sendable {
    public var height, past: Double

    public init(height: Double, past: Double) {
        self.height = height
        self.past = past
    }

    public init(at date: Date, lat: Double, lon: Double) {
        let here = clamp(lat, -89, 89)
        // Days since noon on the first of January 2000, in Greenwich, for the low-precision formulae of the Astronomical Almanac.
        let n = date.timeIntervalSince1970 / 86_400 - 10957.5
        let g = 357.528 + 0.9856003 * n
        let along = 280.46 + 0.9856474 * n + 1.915 * sine(g) + 0.02 * sine(2 * g)
        let tilt = 23.439 - 0.0000004 * n
        let ascension = atan2(cosine(tilt) * sine(along), cosine(along)) / radian
        let declination = asin(sine(tilt) * sine(along)) / radian
        past = modulo(280.46061837 + 360.98564736629 * n + lon - ascension + 180, 360) - 180
        let height = asin(clamp(sine(here) * sine(declination) + cosine(here) * cosine(declination) * cosine(past), -1, 1)) / radian
        // The air lifts what is near the horizon by about half a degree.
        let low = max(height, -1)
        self.height = height + 1.02 / tan((low + 10.3 / (low + 5.11)) * radian) / 60 * smooth(-5, -1, height)
    }
}

/// Where a time zone is, near enough for dawn and dusk: latitude and longitude in whole degrees, old names included. A zone
/// that is not listed gets the latitude of its region, and its longitude from its clock.
enum Zones {
    private static let towns: [String: (Double, String)] = [
        "Europe": (50, "London 52 0,Dublin 53 -6,Lisbon 39 -9,Madrid 40 -4,Paris 49 2,Brussels 51 4,Amsterdam 52 5,Berlin 52 13,Zurich 47 9,Vienna 48 16,Rome 42 12,Prague 50 14,Budapest 48 19,Warsaw 52 21,Copenhagen 56 13,Oslo 60 11,Stockholm 59 18,Helsinki 60 25,Tallinn 59 25,Riga 57 24,Vilnius 55 25,Athens 38 24,Bucharest 44 26,Sofia 43 23,Belgrade 45 20,Kyiv 50 31,Kiev 50 31,Istanbul 41 29,Moscow 56 38"),
        "America": (38, "St_Johns 48 -53,Halifax 45 -64,New_York 41 -74,Toronto 44 -79,Chicago 42 -88,Winnipeg 50 -97,Denver 40 -105,Edmonton 54 -113,Phoenix 33 -112,Los_Angeles 34 -118,Vancouver 49 -123,Anchorage 61 -150,Mexico_City 19 -99,Havana 23 -82,Puerto_Rico 18 -66,Panama 9 -80,Bogota 5 -74,Caracas 10 -67,Guayaquil -2 -80,Lima -12 -77,La_Paz -16 -68,Santiago -33 -71,Argentina/Buenos_Aires -35 -58,Buenos_Aires -35 -58,Montevideo -35 -56,Sao_Paulo -24 -47,Manaus -3 -60"),
        "Asia": (32, "Jerusalem 32 35,Beirut 34 36,Riyadh 25 47,Baghdad 33 44,Tehran 36 51,Dubai 25 55,Karachi 25 67,Kolkata 23 88,Calcutta 23 88,Kathmandu 28 85,Katmandu 28 85,Colombo 7 80,Dhaka 24 90,Dacca 24 90,Yangon 17 96,Rangoon 17 96,Bangkok 14 101,Ho_Chi_Minh 11 107,Saigon 11 107,Jakarta -6 107,Singapore 1 104,Kuala_Lumpur 3 102,Manila 15 121,Hong_Kong 22 114,Taipei 25 122,Shanghai 31 121,Seoul 38 127,Tokyo 36 140,Almaty 43 77,Tashkent 41 69,Novosibirsk 55 83,Vladivostok 43 132"),
        "Africa": (5, "Casablanca 34 -8,Algiers 37 3,Tunis 37 10,Cairo 30 31,Lagos 6 3,Accra 6 0,Nairobi -1 37,Addis_Ababa 9 39,Johannesburg -26 28"),
        "Australia": (-32, "Perth -32 116,Adelaide -35 139,Darwin -12 131,Brisbane -27 153,Sydney -34 151,Melbourne -38 145,Hobart -43 147"),
        "Pacific": (-14, "Honolulu 21 -158,Auckland -37 175"),
        "Atlantic": (35, "Reykjavik 64 -22"),
        "Indian": (-12, ""),
    ]

    static func place(of zone: TimeZone, at date: Date) -> (lat: Double, lon: Double) {
        let parts = zone.identifier.split(separator: "/", maxSplits: 1), town = parts.count > 1 ? String(parts[1]) : ""
        let (latitude, list) = towns[String(parts.first ?? "")] ?? (40, "")
        for line in list.split(separator: ",") {
            let words = line.split(separator: " ")
            if words[0] == town, let lat = Double(words[1]), let lon = Double(words[2]) { return (lat, lon) }
        }
        // Winter is when the clock is furthest behind.
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let year = calendar.component(.year, from: date)
        let offset = [1, 7].compactMap { calendar.date(from: DateComponents(year: year, month: $0, day: 1)) }.map { zone.secondsFromGMT(for: $0) }.min() ?? 0
        return (latitude, Double(offset) / 240)
    }
}

private let radian = Double.pi / 180
private func sine(_ degrees: Double) -> Double { sin(degrees * radian) }
private func cosine(_ degrees: Double) -> Double { cos(degrees * radian) }

func clamp(_ v: Double, _ low: Double = 0, _ high: Double = 1) -> Double { min(high, max(low, v)) }
func mix(_ a: Double, _ b: Double, _ t: Double) -> Double { a + (b - a) * t }
func mix(_ a: SIMD3<Double>, _ b: SIMD3<Double>, _ t: Double) -> SIMD3<Double> { a + (b - a) * t }
func smooth(_ from: Double, _ to: Double, _ v: Double) -> Double {
    let t = clamp((v - from) / (to - from))
    return t * t * (3 - 2 * t)
}
/// Never negative.
func modulo(_ v: Double, _ by: Double) -> Double {
    let left = v.truncatingRemainder(dividingBy: by)
    return left < 0 ? left + by : left
}
func luma(_ c: SIMD3<Double>) -> Double { 0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z }
