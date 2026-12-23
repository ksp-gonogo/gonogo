using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// Headless test for Task 3's <see cref="SystemViewProvider"/>: a fake
    /// <see cref="KspSnapshot"/> carrying the raw <c>"bodies"</c> encoding
    /// (root star with no parent, an orbiting planet with a full orbit, and
    /// a moon missing a couple of raw fields) is mapped to the
    /// <c>trackingStation.bodies</c> payload and asserted against every rule in the
    /// class doc: the parent-index tree, root orbit == null, missing raw
    /// fields → null (never a sentinel), no <c>eccentricAnomaly</c> key
    /// anywhere, and the payload serializing cleanly through the real
    /// production path: <c>StreamData&lt;object?&gt;.Payload</c> via
    /// <c>Sitrep.Contract.Serialization.EnvelopeCodec.WriteStreamData</c>/
    /// <c>ParseStreamData</c>: round-tripping to an equivalent tree.
    /// </summary>
    [Collection("SystemViewProviderStatics")]
    public class SystemViewProviderTests
    {
        [Fact]
        public void BuildSystemBodiesMapsRawBodiesToTypedTreeFixingLegacyWarts()
        {
            var snapshot = new KspSnapshot
            {
                Ut = 100.0,
                Values = new Dictionary<string, object?>
                {
                    ["bodies"] = new List<object?>
                    {
                        // Root star: no parentIndex at all. Deliberately carries
                        // stray orbit-shaped keys to prove the provider
                        // suppresses them for the root regardless.
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Kerbol",
                            ["index"] = 0,
                            ["radius"] = 261_600_000.0,
                            ["sma"] = 999.0, // must be ignored: root has no parent
                        },
                        // Orbiting planet: full orbit data present.
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Kerbin",
                            ["index"] = 1,
                            ["parentIndex"] = 0,
                            ["radius"] = 600_000.0,
                            ["sma"] = 13_599_840_256.0,
                            ["ecc"] = 0.0,
                            ["inc"] = 0.0,
                            ["lan"] = 0.0,
                            ["argPe"] = 0.0,
                            ["meanAnomalyAtEpoch"] = 3.14,
                            ["epoch"] = 0.0,
                        },
                        // Moon of Kerbin: MISSING "radius" entirely and
                        // "ecc" explicitly null: both must map to null,
                        // never a sentinel like -1 or 0.
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Mun",
                            ["index"] = 2,
                            ["parentIndex"] = 1,
                            ["ecc"] = null,
                            ["sma"] = 12_000_000.0,
                            ["inc"] = 0.0,
                            ["lan"] = 0.0,
                            ["argPe"] = 0.0,
                            ["meanAnomalyAtEpoch"] = 1.7,
                            ["epoch"] = 0.0,
                        },
                    },
                },
            };

            var payload = SystemViewProvider.BuildSystemBodies(snapshot);

            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            var bodies = Assert.IsType<List<object?>>(root["bodies"]);
            Assert.Equal(3, bodies.Count);

            var star = Assert.IsType<Dictionary<string, object?>>(bodies[0]);
            Assert.Equal("Kerbol", star["name"]);
            Assert.Equal(0, star["index"]);
            Assert.Null(star["parentIndex"]);
            Assert.Equal(261_600_000.0, star["radius"]);
            Assert.Null(star["orbit"]); // root: no junk orbit
            Assert.False(star.ContainsKey("eccentricAnomaly"));

            var planet = Assert.IsType<Dictionary<string, object?>>(bodies[1]);
            Assert.Equal("Kerbin", planet["name"]);
            Assert.Equal(1, planet["index"]);
            Assert.Equal(0, planet["parentIndex"]); // tree: Kerbin orbits body 0
            Assert.Equal(600_000.0, planet["radius"]);
            var planetOrbit = Assert.IsType<Dictionary<string, object?>>(planet["orbit"]);
            Assert.Equal(13_599_840_256.0, planetOrbit["sma"]);
            Assert.Equal(0.0, planetOrbit["ecc"]);
            Assert.Equal(3.14, planetOrbit["meanAnomalyAtEpoch"]);
            Assert.False(planetOrbit.ContainsKey("eccentricAnomaly"));

            var moon = Assert.IsType<Dictionary<string, object?>>(bodies[2]);
            Assert.Equal("Mun", moon["name"]);
            Assert.Equal(2, moon["index"]);
            Assert.Equal(1, moon["parentIndex"]); // tree: Mun orbits Kerbin (body 1)
            Assert.Null(moon["radius"]); // missing raw field -> null, not 0/-1
            var moonOrbit = Assert.IsType<Dictionary<string, object?>>(moon["orbit"]);
            Assert.Null(moonOrbit["ecc"]); // explicit-null raw field -> null
            Assert.Equal(12_000_000.0, moonOrbit["sma"]);
            Assert.False(moonOrbit.ContainsKey("eccentricAnomaly"));

            // Serializes cleanly through the REAL production path: dropped
            // straight into a StreamData<object?>.Payload and encoded with
            // the existing Sitrep.Core EnvelopeCodec/JsonWriter: no writer
            // changes needed for this payload shape.
            var streamData = new StreamData<object?>
            {
                Topic = SystemViewProvider.Topic,
                Payload = payload,
                Meta = new Meta
                {
                    Source = "system",
                    ValidAt = snapshot.Ut,
                    Seq = 1,
                    DeliveredAt = snapshot.Ut,
                    Vantage = "host",
                    Quality = Quality.Loaded,
                    Active = true,
                    Staleness = Staleness.Fresh,
                },
            };

            var json = EnvelopeCodec.WriteStreamData(streamData);
            Assert.DoesNotContain("eccentricAnomaly", json);

            var parsed = EnvelopeCodec.ParseStreamData(json);
            Assert.Equal(SystemViewProvider.Topic, parsed.Topic);
            var parsedRoot = Assert.IsType<Dictionary<string, object?>>(parsed.Payload);
            var parsedBodies = Assert.IsType<List<object?>>(parsedRoot["bodies"]);
            Assert.Equal(3, parsedBodies.Count);

            var parsedStar = Assert.IsType<Dictionary<string, object?>>(parsedBodies[0]);
            Assert.Null(parsedStar["parentIndex"]);
            Assert.Null(parsedStar["orbit"]);

            var parsedMoon = Assert.IsType<Dictionary<string, object?>>(parsedBodies[2]);
            Assert.Null(parsedMoon["radius"]);
            var parsedMoonOrbit = Assert.IsType<Dictionary<string, object?>>(parsedMoon["orbit"]);
            Assert.Null(parsedMoonOrbit["ecc"]);
        }

        [Fact]
        public void BuildSystemBodiesReturnsNullWhenSnapshotHasNoBodiesYet()
        {
            var snapshot = new KspSnapshot { Ut = 0.0, Values = new Dictionary<string, object?>() };

            Assert.Null(SystemViewProvider.BuildSystemBodies(snapshot));
        }

        [Fact]
        public void BuildSystemBodiesTreatsNonFiniteOrbitElementsAsAbsentNotAsNaNOnTheWire()
        {
            // A non-finite element maps to null, never a NaN/Infinity token on the wire, and nulls only itself because BuildOrbit maps each element independently.
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["bodies"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Kerbin",
                            ["index"] = 0,
                            ["parentIndex"] = null,
                        },
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Mun",
                            ["index"] = 1,
                            ["parentIndex"] = 0,
                            ["radius"] = 200_000.0,
                            ["sma"] = 12_000_000.0,
                            ["ecc"] = 0.0,
                            ["inc"] = 0.0,
                            ["lan"] = double.NaN,
                            ["argPe"] = double.PositiveInfinity,
                            ["meanAnomalyAtEpoch"] = 1.7,
                            ["epoch"] = 0.0,
                        },
                    },
                },
            };

            var payload = SystemViewProvider.BuildSystemBodies(snapshot);

            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            var bodies = Assert.IsType<List<object?>>(root["bodies"]);
            var moon = Assert.IsType<Dictionary<string, object?>>(bodies[1]);
            var moonOrbit = Assert.IsType<Dictionary<string, object?>>(moon["orbit"]);
            Assert.Null(moonOrbit["lan"]);
            Assert.Null(moonOrbit["argPe"]);
            Assert.Equal(12_000_000.0, moonOrbit["sma"]); // rest of the record unaffected

            var streamData = new StreamData<object?>
            {
                Topic = SystemViewProvider.Topic,
                Payload = payload,
                Meta = new Meta { Source = "system", ValidAt = 0, Vantage = "host", Quality = Quality.Loaded, Active = true, Staleness = Staleness.Fresh },
            };
            var json = EnvelopeCodec.WriteStreamData(streamData);
            Assert.DoesNotContain("NaN", json);
            Assert.DoesNotContain("Infinity", json);
        }

        [Fact]
        public void BuildSystemBodiesCarriesTheAlmanacEnrichmentFields()
        {
            // The almanac enrichment field set: gravParameter (the
            // compute primitive), soi, rotationPeriod, tidallyLocked, hasOcean,
            // description, and a nested atmosphere object -- null when airless.
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["bodies"] = new List<object?>
                    {
                        // Airless, oceanless body (e.g. the Mun): atmosphere -> null.
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Mun",
                            ["index"] = 0,
                            ["parentIndex"] = null,
                            ["radius"] = 200_000.0,
                            ["gravParameter"] = 6.5138398e10,
                            ["sphereOfInfluence"] = 2_429_559.1,
                            ["rotationPeriod"] = 138_984.38,
                            ["tidallyLocked"] = true,
                            ["hasOcean"] = false,
                            ["description"] = "The Mun.",
                            ["hasAtmosphere"] = false,
                        },
                        // Oxygenated atmosphere + ocean (e.g. Kerbin).
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Kerbin",
                            ["index"] = 1,
                            ["parentIndex"] = 0,
                            ["radius"] = 600_000.0,
                            ["gravParameter"] = 3.5316e12,
                            ["sphereOfInfluence"] = 84_159_286.0,
                            ["rotationPeriod"] = 21_549.425,
                            ["tidallyLocked"] = false,
                            ["hasOcean"] = true,
                            ["highestTerrain"] = 6_761.0,
                            ["description"] = "Kerbin.",
                            ["hasAtmosphere"] = true,
                            ["atmosphereDepth"] = 70_000.0,
                            ["atmosphereHasOxygen"] = true,
                            ["atmosphereSeaLevelPressure"] = 101.325,
                            ["atmospherePressureAltitudes"] = new[] { 0.0, 5_600.0, 20_000.0 },
                            ["atmospherePressureSamples"] = new[] { 101.325, 37.2782, 1.75708 },
                            ["sma"] = 13_599_840_256.0,
                            ["ecc"] = 0.0,
                            ["meanAnomalyAtEpoch"] = 3.14,
                            ["epoch"] = 0.0,
                        },
                    },
                },
            };

            var payload = SystemViewProvider.BuildSystemBodies(snapshot);
            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            var bodies = Assert.IsType<List<object?>>(root["bodies"]);

            var mun = Assert.IsType<Dictionary<string, object?>>(bodies[0]);
            Assert.Equal(6.5138398e10, mun["gravParameter"]);
            Assert.Equal(2_429_559.1, mun["sphereOfInfluence"]);
            Assert.Equal(138_984.38, mun["rotationPeriod"]);
            Assert.Equal(true, mun["tidallyLocked"]);
            Assert.Equal(false, mun["hasOcean"]);
            Assert.Equal("The Mun.", mun["description"]);
            Assert.Null(mun["atmosphere"]); // airless -> null, never an empty descriptor

            // A body with no terrain map states no highest terrain, never 0.
            Assert.Null(mun["highestTerrain"]);
            var kerbin = Assert.IsType<Dictionary<string, object?>>(bodies[1]);
            Assert.Equal(6_761.0, kerbin["highestTerrain"]);
            Assert.Equal(3.5316e12, kerbin["gravParameter"]);
            Assert.Equal(84_159_286.0, kerbin["sphereOfInfluence"]);
            Assert.Equal(true, kerbin["hasOcean"]);
            var atmo = Assert.IsType<Dictionary<string, object?>>(kerbin["atmosphere"]);
            Assert.Equal(70_000.0, atmo["depth"]);
            Assert.Equal(true, atmo["hasOxygen"]);
            Assert.Equal(101.325, atmo["seaLevelPressure"]);
            Assert.Equal(new[] { 0.0, 5_600.0, 20_000.0 }, atmo["pressureAltitudes"]);
            Assert.Equal(new[] { 101.325, 37.2782, 1.75708 }, atmo["pressures"]);

            // Serializes cleanly through the real production path (no NaN/Infinity).
            var streamData = new StreamData<object?>
            {
                Topic = SystemViewProvider.Topic,
                Payload = payload,
                Meta = new Meta { Source = "system", ValidAt = 0, Vantage = "host", Quality = Quality.Loaded, Active = true, Staleness = Staleness.Fresh },
            };
            var json = EnvelopeCodec.WriteStreamData(streamData);
            var parsed = EnvelopeCodec.ParseStreamData(json);
            var parsedRoot = Assert.IsType<Dictionary<string, object?>>(parsed.Payload);
            var parsedBodies = Assert.IsType<List<object?>>(parsedRoot["bodies"]);
            var parsedKerbin = Assert.IsType<Dictionary<string, object?>>(parsedBodies[1]);
            var parsedAtmo = Assert.IsType<Dictionary<string, object?>>(parsedKerbin["atmosphere"]);
            Assert.Equal(70_000.0, parsedAtmo["depth"]);
            var parsedPressures = Assert.IsType<List<object?>>(parsedAtmo["pressures"]);
            Assert.Equal(new object?[] { 101.325, 37.2782, 1.75708 }, parsedPressures);
        }

        [Fact]
        public void BuildSystemBodiesCarriesTheRotationPhaseBesideTheRate()
        {
            /* The raw snapshot has carried initialRotation since G-2 and this
               mapping dropped it, which left every body-fixed coordinate on the
               wire unplaceable: a client knew how fast a body turns and not
               where it was pointing. The pair travels together or neither half
               is any use, so both are asserted here. */
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["bodies"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Kerbin",
                            ["index"] = 0,
                            ["parentIndex"] = null,
                            ["radius"] = 600_000.0,
                            ["rotationPeriod"] = 21_549.425,
                            ["initialRotation"] = 90.0,
                        },
                        // A body the live game has not populated yet: absent
                        // rather than a zero, because zero is a real phase.
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Mun",
                            ["index"] = 1,
                            ["parentIndex"] = 0,
                            ["radius"] = 200_000.0,
                            ["rotationPeriod"] = 138_984.38,
                        },
                    },
                },
            };

            var payload = SystemViewProvider.BuildSystemBodies(snapshot);
            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            var bodies = Assert.IsType<List<object?>>(root["bodies"]);

            var kerbin = Assert.IsType<Dictionary<string, object?>>(bodies[0]);
            Assert.Equal(21_549.425, kerbin["rotationPeriod"]);
            Assert.Equal(90.0, kerbin["initialRotation"]);

            var mun = Assert.IsType<Dictionary<string, object?>>(bodies[1]);
            Assert.Equal(138_984.38, mun["rotationPeriod"]);
            Assert.Null(mun["initialRotation"]);
        }

        [Fact]
        public void BuildSystemBodiesCarriesTheThermalFiguresAndTheStarsOutput()
        {
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["solarLuminosity"] = 3.16e24,
                    ["spaceTemperature"] = 4.0,
                    ["bodies"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Kerbin",
                            ["index"] = 1,
                            ["parentIndex"] = 0,
                            ["radius"] = 600_000.0,
                            ["thermalEmissivity"] = 0.9,
                            ["thermalAlbedo"] = 0.35,
                            ["thermalSolarDayLength"] = 21_600.0,
                            ["thermalCoreTemperatureOffset"] = 0.0,
                            ["thermalSeaLevelTemperature"] = 288.15,
                            ["thermalLatitudeBias"] = new[] { 0.0, 0.0, 0.0, -0.1, 90.0, -50.0, -0.2, 0.0 },
                            ["thermalLatitudeSunMult"] = new[] { 0.0, 20.0, 0.0, 0.0 },
                            ["thermalAxialSunBias"] = new[] { 0.0, 0.0, 0.0, 0.0 },
                            ["thermalAxialSunMult"] = new[] { 0.0, 0.0, 0.0, 0.0 },
                            ["thermalEccentricityBias"] = new[] { 0.0, 0.0, 0.0, 0.0 },
                        },
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Sun",
                            ["index"] = 0,
                            ["parentIndex"] = null,
                            ["radius"] = 261_600_000.0,
                        },
                    },
                },
            };

            var payload = Assert.IsType<Dictionary<string, object?>>(
                SystemViewProvider.BuildSystemBodies(snapshot));
            Assert.Equal(3.16e24, payload["solarLuminosity"]);
            Assert.Equal(4.0, payload["spaceTemperature"]);
            var bodies = Assert.IsType<List<object?>>(payload["bodies"]);
            var thermal = Assert.IsType<Dictionary<string, object?>>(
                Assert.IsType<Dictionary<string, object?>>(bodies[0])["thermal"]);
            Assert.Equal(0.35, thermal["albedo"]);
            Assert.Equal(288.15, thermal["seaLevelTemperature"]);
            var latBias = Assert.IsType<List<object?>>(thermal["latitudeTemperatureBias"]);
            Assert.Equal(2, latBias.Count);
            var second = Assert.IsType<Dictionary<string, object?>>(latBias[1]);
            Assert.Equal(90.0, second["angleDegrees"]);
            Assert.Equal(-50.0, second["temperature"]);
            Assert.Equal(-0.2, second["inSlope"]);
            Assert.Equal(0.0, second["outSlope"]);
            Assert.Null(Assert.IsType<Dictionary<string, object?>>(bodies[1])["thermal"]);
        }

        [Fact]
        public void BuildSystemBodiesDropsAPressureProfileItCannotPairUp()
        {
            /* Half a profile is worse than none: a consumer pairing the two
               arrays by index would read a pressure against the wrong altitude
               and have no way to notice, so a mismatched or lone array is
               dropped whole rather than passed on. */
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["bodies"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Kerbin",
                            ["index"] = 0,
                            ["parentIndex"] = null,
                            ["radius"] = 600_000.0,
                            ["hasAtmosphere"] = true,
                            ["atmosphereDepth"] = 70_000.0,
                            ["atmospherePressureAltitudes"] = new[] { 0.0, 5_600.0, 20_000.0 },
                            ["atmospherePressureSamples"] = new[] { 101.325, 37.2782 },
                        },
                    },
                },
            };

            var payload = Assert.IsType<Dictionary<string, object?>>(
                SystemViewProvider.BuildSystemBodies(snapshot));
            var bodies = Assert.IsType<List<object?>>(payload["bodies"]);
            var atmo = Assert.IsType<Dictionary<string, object?>>(
                Assert.IsType<Dictionary<string, object?>>(bodies[0])["atmosphere"]);

            Assert.Equal(70_000.0, atmo["depth"]);
            Assert.Null(atmo["pressureAltitudes"]);
            Assert.Null(atmo["pressures"]);
        }

        [Fact]
        public void BuildSystemBodiesCarriesIsHomeTrueOnExactlyTheHomeBody()
        {
            // isHome is what a client locates home by, so the provider must
            // pass the raw producer's flag through unchanged: true on exactly
            // the flagged body and null (not false) on every other body the
            // raw producer did not flag at all.
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["bodies"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Kerbol",
                            ["index"] = 0,
                        },
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Kerbin",
                            ["index"] = 1,
                            ["parentIndex"] = 0,
                            ["isHome"] = true,
                        },
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Mun",
                            ["index"] = 2,
                            ["parentIndex"] = 1,
                        },
                    },
                },
            };

            var payload = SystemViewProvider.BuildSystemBodies(snapshot);
            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            var bodies = Assert.IsType<List<object?>>(root["bodies"]);

            var star = Assert.IsType<Dictionary<string, object?>>(bodies[0]);
            var kerbin = Assert.IsType<Dictionary<string, object?>>(bodies[1]);
            var mun = Assert.IsType<Dictionary<string, object?>>(bodies[2]);

            Assert.Null(star["isHome"]);
            Assert.Equal(true, kerbin["isHome"]);
            Assert.Null(mun["isHome"]);

            // Serializes cleanly through the real production path, true on
            // exactly the one body after a round trip.
            var streamData = new StreamData<object?>
            {
                Topic = SystemViewProvider.Topic,
                Payload = payload,
                Meta = new Meta { Source = "system", ValidAt = 0, Vantage = "host", Quality = Quality.Loaded, Active = true, Staleness = Staleness.Fresh },
            };
            var json = EnvelopeCodec.WriteStreamData(streamData);
            var parsed = EnvelopeCodec.ParseStreamData(json);
            var parsedRoot2 = Assert.IsType<Dictionary<string, object?>>(parsed.Payload);
            var parsedBodies2 = Assert.IsType<List<object?>>(parsedRoot2["bodies"]);
            var homeFlags = parsedBodies2
                .Select(b => Assert.IsType<Dictionary<string, object?>>(b))
                .Select(b => b.TryGetValue("isHome", out var v) ? v : null)
                .ToList();
            Assert.Single(homeFlags, v => v is true);
        }

        [Fact]
        public void BuildSystemBodiesCarriesVisitedAsFalseTrueAndNullWithoutCollapsingThem()
        {
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["bodies"] = new List<object?>
                    {
                        new Dictionary<string, object?> { ["name"] = "Kerbin", ["index"] = 1, ["visited"] = true },
                        new Dictionary<string, object?> { ["name"] = "Duna", ["index"] = 2, ["visited"] = false },
                        new Dictionary<string, object?> { ["name"] = "Eve", ["index"] = 3 },
                    },
                },
            };

            var root = Assert.IsType<Dictionary<string, object?>>(SystemViewProvider.BuildSystemBodies(snapshot));
            var bodies = Assert.IsType<List<object?>>(root["bodies"])
                .Select(b => Assert.IsType<Dictionary<string, object?>>(b))
                .ToList();

            Assert.Equal(true, bodies[0]["visited"]);
            Assert.Equal(false, bodies[1]["visited"]);
            Assert.Null(bodies[2]["visited"]);
        }

        // trackingStation.catalog -- the raw roster each centre's catalog is built from

        [Fact]
        public void BuildTargetAvailableMapsEveryKindWithStableIdsDistanceAndIsCurrent()
        {
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["targetAvailable"] = new Dictionary<string, object?>
                    {
                        ["entries"] = new List<object?>
                        {
                            new Dictionary<string, object?>
                            {
                                ["kind"] = "Vessel",
                                ["name"] = "Munar Relay",
                                ["vesselId"] = "66666666-7777-8888-9999-000000000000",
                                ["vesselType"] = "Relay",
                                ["situation"] = "ORBITING",
                                ["distance"] = 42000.0,
                                ["isCurrent"] = true,
                            },
                            new Dictionary<string, object?>
                            {
                                ["kind"] = "Part",
                                ["name"] = "Clamp-O-Tron Sr.",
                                ["vesselId"] = "66666666-7777-8888-9999-000000000000",
                                ["partId"] = 4242.0,
                                ["vesselType"] = "Relay",
                                ["distance"] = 88.0,
                                ["isCurrent"] = false,
                            },
                            new Dictionary<string, object?>
                            {
                                ["kind"] = "Body",
                                ["name"] = "Mun",
                                ["bodyIndex"] = 2,
                                ["distance"] = 2_000_000.0,
                                ["isCurrent"] = false,
                            },
                            // dropped: a Vessel entry with no id can't round-trip.
                            new Dictionary<string, object?> { ["kind"] = "Vessel", ["name"] = "No Id" },
                        },
                    },
                },
            };

            var payload = SystemViewProvider.BuildTargetAvailable(snapshot);

            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            var entries = Assert.IsType<List<object?>>(root["entries"]);
            Assert.Equal(3, entries.Count); // the idless vessel is dropped

            var vessel = Assert.IsType<Dictionary<string, object?>>(entries[0]);
            Assert.Equal((int)TargetKind.Vessel, vessel["kind"]);
            Assert.Equal("66666666-7777-8888-9999-000000000000", vessel["vesselId"]);
            Assert.Equal((int)VesselType.Relay, vessel["vesselType"]);
            Assert.Equal((int)Situation.Orbiting, vessel["situation"]);
            Assert.Equal(42000.0, vessel["distance"]);
            Assert.Equal(true, vessel["isCurrent"]);

            var part = Assert.IsType<Dictionary<string, object?>>(entries[1]);
            Assert.Equal((int)TargetKind.Part, part["kind"]);
            Assert.Equal(4242u, part["partId"]);
            Assert.Equal("66666666-7777-8888-9999-000000000000", part["vesselId"]);

            var body = Assert.IsType<Dictionary<string, object?>>(entries[2]);
            Assert.Equal((int)TargetKind.Body, body["kind"]);
            Assert.Equal(2, body["bodyIndex"]);
            Assert.Null(body["vesselType"]);
        }

        [Fact]
        public void BuildTargetAvailableReturnsNullWhenNoGroup()
        {
            var snapshot = new KspSnapshot { Ut = 0.0, Values = new Dictionary<string, object?>() };
            Assert.Null(SystemViewProvider.BuildTargetAvailable(snapshot));
        }

        [Fact]
        public void BuildCatalogMapsEveryVesselAndResolvesMainBodyToAnIndex()
        {
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["bodies"] = new List<object?>
                    {
                        new Dictionary<string, object?> { ["name"] = "Kerbin", ["index"] = 1 },
                        new Dictionary<string, object?> { ["name"] = "Mun", ["index"] = 2 },
                    },
                    ["vessels"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["id"] = "11111111-2222-3333-4444-555555555555",
                            ["name"] = "Kerbal X",
                            ["vesselType"] = "Ship",
                            ["situation"] = "ORBITING",
                            ["mainBody"] = "Kerbin",
                        },
                        new Dictionary<string, object?>
                        {
                            ["id"] = "66666666-7777-8888-9999-000000000000",
                            ["name"] = "Munar Relay",
                            ["vesselType"] = "Relay",
                            ["situation"] = "ORBITING",
                            ["mainBody"] = "Mun",
                        },
                    },
                },
            };

            var payload = SystemViewProvider.BuildTrackingStationCatalog(snapshot);

            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            var vessels = Assert.IsType<List<object?>>(root["entries"]);
            Assert.Equal(2, vessels.Count);

            var first = Assert.IsType<Dictionary<string, object?>>(vessels[0]);
            Assert.Equal("11111111-2222-3333-4444-555555555555", first["vesselId"]);
            Assert.Equal("Kerbal X", first["name"]);
            Assert.Equal((int)VesselType.Ship, first["vesselType"]);
            Assert.Equal((int)Situation.Orbiting, first["situation"]);
            Assert.Equal(1, first["bodyIndex"]);

            var second = Assert.IsType<Dictionary<string, object?>>(vessels[1]);
            Assert.Equal(2, second["bodyIndex"]); // "Mun" -> index 2
        }

        [Fact]
        public void BuildCatalogCarriesAGroundCraftsSiteAndCoordinatesAndNothingForOneInFlight()
        {
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["bodies"] = new List<object?>
                    {
                        new Dictionary<string, object?> { ["name"] = "Kerbin", ["index"] = 1 },
                    },
                    ["vessels"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["id"] = "aaaaaaaa-0000-0000-0000-000000000001",
                            ["name"] = "Sally-Hut 1",
                            ["vesselType"] = "Base",
                            ["situation"] = "LANDED",
                            ["mainBody"] = "Kerbin",
                            ["landedAt"] = "Runway",
                            ["latitude"] = -0.0486,
                            ["longitude"] = -74.7244,
                        },
                        new Dictionary<string, object?>
                        {
                            ["id"] = "aaaaaaaa-0000-0000-0000-000000000002",
                            ["name"] = "Sally-Hut 1",
                            ["vesselType"] = "Base",
                            ["situation"] = "ORBITING",
                            ["mainBody"] = "Kerbin",
                        },
                    },
                },
            };

            var root = Assert.IsType<Dictionary<string, object?>>(SystemViewProvider.BuildTrackingStationCatalog(snapshot));
            var vessels = Assert.IsType<List<object?>>(root["entries"]);

            var ground = Assert.IsType<Dictionary<string, object?>>(vessels[0]);
            Assert.Equal("Runway", ground["landedAt"]);
            Assert.Equal(-0.0486, ground["latitude"]);
            Assert.Equal(-74.7244, ground["longitude"]);

            var orbiting = Assert.IsType<Dictionary<string, object?>>(vessels[1]);
            Assert.Null(orbiting["landedAt"]);
            Assert.Null(orbiting["latitude"]);
            Assert.Null(orbiting["longitude"]);
        }

        [Fact]
        public void BuildCatalogMapsEachVesselsOwnOrbitViaTheSharedBuildOrbitRoutine()
        {
            // The join a TrackingStation graph node uses to derive its position:
            // no separate node-position field, see CatalogEntry.Orbit's
            // own doc comment. Reuses the same raw key set (and the same
            // BuildOrbit helper) BuildBody uses for BodyEntry.Orbit.
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["vessels"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["id"] = "11111111-2222-3333-4444-555555555555",
                            ["name"] = "Kerbal X",
                            ["sma"] = 700000.0,
                            ["ecc"] = 0.01,
                            ["inc"] = 0.05,
                            ["lan"] = 12.0,
                            ["argPe"] = 34.0,
                            ["meanAnomalyAtEpoch"] = 1.2,
                            ["epoch"] = 500.0,
                        },
                        new Dictionary<string, object?>
                        {
                            // No orbitDriver to read (e.g. a settling scene
                            // transition): the producer omits the orbit keys
                            // entirely rather than emit an all-null block.
                            ["id"] = "22222222-0000-0000-0000-000000000000",
                            ["name"] = "No Orbit Yet",
                        },
                    },
                },
            };

            var payload = SystemViewProvider.BuildTrackingStationCatalog(snapshot);

            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            var vessels = Assert.IsType<List<object?>>(root["entries"]);

            var withOrbit = Assert.IsType<Dictionary<string, object?>>(vessels[0]);
            var orbit = Assert.IsType<Dictionary<string, object?>>(withOrbit["orbit"]);
            Assert.Equal(700000.0, orbit["sma"]);
            Assert.Equal(0.01, orbit["ecc"]);
            Assert.Equal(0.05, orbit["inc"]);
            Assert.Equal(12.0, orbit["lan"]);
            Assert.Equal(34.0, orbit["argPe"]);
            Assert.Equal(1.2, orbit["meanAnomalyAtEpoch"]);
            Assert.Equal(500.0, orbit["epoch"]);

            var withoutOrbit = Assert.IsType<Dictionary<string, object?>>(vessels[1]);
            Assert.Null(withoutOrbit["orbit"]);
        }

        [Fact]
        public void BuildCatalogDropsAnEntryWithNoResolvableIdRatherThanFabricatingOne()
        {
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["vessels"] = new List<object?>
                    {
                        new Dictionary<string, object?> { ["name"] = "No Id Vessel" }, // missing "id"
                        new Dictionary<string, object?> { ["id"] = "", ["name"] = "Empty Id Vessel" },
                        new Dictionary<string, object?> { ["id"] = "22222222-0000-0000-0000-000000000000", ["name"] = "Valid" },
                    },
                },
            };

            var payload = SystemViewProvider.BuildTrackingStationCatalog(snapshot);

            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            var vessels = Assert.IsType<List<object?>>(root["entries"]);
            var entry = Assert.Single(vessels);
            var dict = Assert.IsType<Dictionary<string, object?>>(entry);
            Assert.Equal("22222222-0000-0000-0000-000000000000", dict["vesselId"]);
        }

        [Fact]
        public void BuildCatalogLeavesBodyIndexNullWhenMainBodyIsAbsentOrUnresolved()
        {
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["bodies"] = new List<object?>
                    {
                        new Dictionary<string, object?> { ["name"] = "Kerbin", ["index"] = 1 },
                    },
                    ["vessels"] = new List<object?>
                    {
                        new Dictionary<string, object?> { ["id"] = "id-1", ["name"] = "No Body" }, // mainBody absent
                        new Dictionary<string, object?> { ["id"] = "id-2", ["name"] = "Unknown Body", ["mainBody"] = "Eeloo" },
                    },
                },
            };

            var payload = SystemViewProvider.BuildTrackingStationCatalog(snapshot);

            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            var vessels = Assert.IsType<List<object?>>(root["entries"]);
            var first = Assert.IsType<Dictionary<string, object?>>(vessels[0]);
            var second = Assert.IsType<Dictionary<string, object?>>(vessels[1]);
            Assert.Null(first["bodyIndex"]);
            Assert.Null(second["bodyIndex"]);
        }

        [Fact]
        public void BuildCatalogReturnsEmptyRosterNotNullWhenTheListIsEmpty()
        {
            // Distinguishes "no data yet" (no "vessels" key -> null payload,
            // covered above) from "FlightGlobals genuinely reports zero
            // vessels" (key present, empty list -> {"entries": []}).
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?> { ["vessels"] = new List<object?>() },
            };

            var payload = SystemViewProvider.BuildTrackingStationCatalog(snapshot);

            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            Assert.Empty(Assert.IsType<List<object?>>(root["entries"]));
        }

        [Fact]
        public void BuildCatalogReturnsNullWhenSnapshotHasNoVesselsKeyAtAll()
        {
            var snapshot = new KspSnapshot { Ut = 0.0, Values = new Dictionary<string, object?>() };

            Assert.Null(SystemViewProvider.BuildTrackingStationCatalog(snapshot));
        }

        [Fact]
        public void BuildCatalogMapsCrewAndCommsFieldsWhenThePresenterReadThem()
        {
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["vessels"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["id"] = "11111111-2222-3333-4444-555555555555",
                            ["name"] = "Crewed Station",
                            ["crewCount"] = 3,
                            ["crewCapacity"] = 6,
                            ["commsConnected"] = true,
                            ["commsControlSource"] = "Full",
                            ["commsRouteHops"] = 2,
                        },
                    },
                },
            };

            var payload = SystemViewProvider.BuildTrackingStationCatalog(snapshot);

            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            var vessels = Assert.IsType<List<object?>>(root["entries"]);
            var entry = Assert.IsType<Dictionary<string, object?>>(Assert.Single(vessels));

            Assert.Equal(3, entry["crewCount"]);
            Assert.Equal(6, entry["crewCapacity"]);
            Assert.Equal(true, entry["commsConnected"]);
            Assert.Equal((int)RosterCommsControlSource.Full, entry["commsControlSource"]);
            Assert.Equal(2, entry["commsRouteHops"]);
        }

        [Fact]
        public void BuildCatalogLeavesCrewAndCommsNullWhenThePresenterCouldNotReadThem()
        {
            // The producer omits crewCount/crewCapacity/commsConnected/
            // commsControlSource entirely (never a fabricated zero/false)
            // whenever its own try/catch caught something: assert the
            // mapper preserves that as a typed null, not a sentinel.
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["vessels"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["id"] = "22222222-0000-0000-0000-000000000000",
                            ["name"] = "Unresolvable Debris",
                        },
                    },
                },
            };

            var payload = SystemViewProvider.BuildTrackingStationCatalog(snapshot);

            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            var vessels = Assert.IsType<List<object?>>(root["entries"]);
            var entry = Assert.IsType<Dictionary<string, object?>>(Assert.Single(vessels));

            Assert.Null(entry["crewCount"]);
            Assert.Null(entry["crewCapacity"]);
            Assert.Null(entry["commsConnected"]);
            Assert.Null(entry["commsControlSource"]);
            Assert.Null(entry["commsRouteHops"]);
        }

        [Theory]
        [InlineData("None", RosterCommsControlSource.None)]
        [InlineData("Partial", RosterCommsControlSource.Partial)]
        [InlineData("Full", RosterCommsControlSource.Full)]
        [InlineData("Unknown", RosterCommsControlSource.Unknown)]
        public void BuildCatalogMapsEveryRosterControlSourceTier(string raw, RosterCommsControlSource expected)
        {
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["vessels"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["id"] = "33333333-0000-0000-0000-000000000000",
                            ["commsControlSource"] = raw,
                        },
                    },
                },
            };

            var payload = SystemViewProvider.BuildTrackingStationCatalog(snapshot);
            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            var vessels = Assert.IsType<List<object?>>(root["entries"]);
            var entry = Assert.IsType<Dictionary<string, object?>>(Assert.Single(vessels));

            Assert.Equal((int)expected, entry["commsControlSource"]);
        }

        // game.dlc -- installed-DLC capability capture-add (Meta.Dlc path)

        [Fact]
        public void BuildGameDlcMapsRawDlcGroupToTwoBoolsAndSerializesCleanly()
        {
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["dlc"] = new Dictionary<string, object?>
                    {
                        ["breakingGround"] = true,
                        ["makingHistory"] = false,
                    },
                },
            };

            var payload = SystemViewProvider.BuildGameDlc(snapshot);

            var root = Assert.IsType<Dictionary<string, object?>>(payload);
            Assert.Equal(true, root["breakingGround"]);
            Assert.Equal(false, root["makingHistory"]);

            // Serializes through the REAL production path, same as the other
            // system.* payloads above.
            var streamData = new StreamData<object?>
            {
                Topic = SystemViewProvider.DlcTopic,
                Payload = payload,
                Meta = new Meta { Source = "system", ValidAt = 0, Vantage = "host", Quality = Quality.Loaded, Active = true, Staleness = Staleness.Fresh },
            };
            var json = EnvelopeCodec.WriteStreamData(streamData);
            var parsed = EnvelopeCodec.ParseStreamData(json);
            Assert.Equal(SystemViewProvider.DlcTopic, parsed.Topic);
            var parsedRoot = Assert.IsType<Dictionary<string, object?>>(parsed.Payload);
            Assert.Equal(true, parsedRoot["breakingGround"]);
            Assert.Equal(false, parsedRoot["makingHistory"]);
        }

        [Fact]
        public void BuildGameDlcDefaultsAMissingExpansionBoolToFalseNotNull()
        {
            // A present-but-partial "dlc" group (only breakingGround supplied)
            // still emits two plain bools -- the unmentioned expansion is
            // treated as not installed, never a null on the wire.
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["dlc"] = new Dictionary<string, object?> { ["breakingGround"] = true },
                },
            };

            var root = Assert.IsType<Dictionary<string, object?>>(SystemViewProvider.BuildGameDlc(snapshot));
            Assert.Equal(true, root["breakingGround"]);
            Assert.Equal(false, root["makingHistory"]);
        }

        [Fact]
        public void BuildGameDlcReturnsNullWhenSnapshotHasNoDlcGroupAtAll()
        {
            // "No sample yet" (no "dlc" key) is null -- distinct from "DLC
            // genuinely absent" (key present, both bools false).
            var snapshot = new KspSnapshot { Ut = 0.0, Values = new Dictionary<string, object?>() };

            Assert.Null(SystemViewProvider.BuildGameDlc(snapshot));
        }

        [Fact]
        public void GameDlcContractTypeMirrorsTheProviderWireShapeExactly()
        {
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["dlc"] = new Dictionary<string, object?>
                    {
                        ["breakingGround"] = true,
                        ["makingHistory"] = true,
                    },
                },
            };

            var root = Assert.IsType<Dictionary<string, object?>>(SystemViewProvider.BuildGameDlc(snapshot));

            // Exactly { breakingGround, makingHistory } -- no `meta` on a
            // game.* payload (it rides the envelope).
            Assert.Equal(WireFieldNamesOf(typeof(GameDlc)), root.Keys.ToHashSet());
        }

        // ----------------------------------------------------------------
        // Contract-shape mirror (P0.5): the named Sitrep.Contract payload
        // types (SystemBodies/BodyEntry/OrbitEntry, TrackingStationCatalog/
        // CatalogEntry) exist so a widget resolves a real payload type
        // instead of `unknown`. They are TYPING-ONLY, they do NOT
        // participate in serialization (JsonWriter walks the provider's live
        // value tree, not these POCOs). Nothing at compile time binds the
        // POCO field set to the dict keys the provider actually emits, so
        // these tests bind them at run time: every field name the provider
        // puts on the wire must equal the camelCased public-property set of
        // its contract type (RtConfig's CamelCaseForProperties rule), and no
        // more. A rename/add/remove on either side (or a `meta` key
        // creeping onto a system.* payload) fails here.
        // ----------------------------------------------------------------

        // RtConfig.CamelCaseForProperties: lowercase the first char only
        // (every property here is single-or-multi-word PascalCase, e.g.
        // MeanAnomalyAtEpoch -> meanAnomalyAtEpoch, ArgPe -> argPe).
        private static string CamelCase(string pascal) =>
            pascal.Length == 0 ? pascal : char.ToLowerInvariant(pascal[0]) + pascal.Substring(1);

        private static HashSet<string> WireFieldNamesOf(Type contractType) =>
            contractType
                .GetProperties(BindingFlags.Public | BindingFlags.Instance)
                .Select(p => CamelCase(p.Name))
                .ToHashSet();

        private static HashSet<string> KeysOf(object? node) =>
            Assert.IsType<Dictionary<string, object?>>(node).Keys.ToHashSet();

        [Fact]
        public void SystemBodiesContractTypeMirrorsTheProviderWireShapeExactly()
        {
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["bodies"] = new List<object?>
                    {
                        new Dictionary<string, object?> { ["name"] = "Kerbol", ["index"] = 0, ["radius"] = 261_600_000.0 },
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Kerbin",
                            ["index"] = 1,
                            ["parentIndex"] = 0,
                            ["radius"] = 600_000.0,
                            ["sma"] = 13_599_840_256.0,
                            ["ecc"] = 0.0,
                            ["inc"] = 0.0,
                            ["lan"] = 0.0,
                            ["argPe"] = 0.0,
                            ["meanAnomalyAtEpoch"] = 3.14,
                            ["epoch"] = 0.0,
                        },
                    },
                },
            };

            var root = Assert.IsType<Dictionary<string, object?>>(SystemViewProvider.BuildSystemBodies(snapshot));

            // Top level: exactly { bodies }, no `meta` on a system.* payload.
            Assert.Equal(WireFieldNamesOf(typeof(SystemBodies)), root.Keys.ToHashSet());

            var bodies = Assert.IsType<List<object?>>(root["bodies"]);
            var planet = Assert.IsType<Dictionary<string, object?>>(bodies[1]);
            Assert.Equal(WireFieldNamesOf(typeof(BodyEntry)), KeysOf(planet));
            // A conic about the parent alone states no parameter of its own; BodyOrbitIncludesOwnMassTests holds the one that does.
            Assert.Equal(
                WireFieldNamesOf(typeof(OrbitEntry)).Where(name => name != "orbitGravParameter").ToHashSet(),
                KeysOf(planet["orbit"]));

            // The eccentricAnomaly wart cannot exist on either the wire or the type.
            Assert.DoesNotContain("eccentricAnomaly", WireFieldNamesOf(typeof(OrbitEntry)));
            Assert.DoesNotContain("eccentricAnomaly", KeysOf(planet["orbit"]));
        }

        [Fact]
        public void CatalogContractTypeMirrorsTheProviderWireShapeExactly()
        {
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["bodies"] = new List<object?>
                    {
                        new Dictionary<string, object?> { ["name"] = "Kerbin", ["index"] = 1 },
                    },
                    ["vessels"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["id"] = "11111111-2222-3333-4444-555555555555",
                            ["name"] = "Kerbal X",
                            ["vesselType"] = "Ship",
                            ["situation"] = "ORBITING",
                            ["mainBody"] = "Kerbin",
                        },
                    },
                },
            };

            var root = Assert.IsType<Dictionary<string, object?>>(SystemViewProvider.BuildTrackingStationCatalog(snapshot));

            Assert.Equal(WireFieldNamesOf(typeof(TrackingStationCatalog)), root.Keys.ToHashSet());

            var vessels = Assert.IsType<List<object?>>(root["entries"]);
            Assert.Equal(WireFieldNamesOf(typeof(CatalogEntry)), KeysOf(vessels[0]));
        }
    }
}
