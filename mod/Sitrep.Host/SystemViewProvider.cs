using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// KSP-free mapping logic for the "Tracking Station" typed stream topic
    /// (<see cref="Topic"/> = <c>"trackingStation.bodies"</c>). Reads the raw body
    /// data an <see cref="IKspHost.Sample"/> snapshot carries and produces
    /// the clean, typed <c>trackingStation.bodies</c> wire payload: an explicit
    /// parent-index tree instead of flat <c>b.*[idx]</c> keys, no in-band
    /// numeric sentinels for missing data, and no <c>eccentricAnomaly</c>
    /// field.
    ///
    /// This class does not touch the Courier/transport, Task 4's
    /// MonoBehaviour pipeline calls <see cref="BuildSystemBodies"/> and
    /// records the result with <c>courier.record("system", Topic, payload, ut)</c>.
    ///
    /// <para><b>Raw snapshot encoding (Task 4 must populate exactly this
    /// shape in <see cref="KspSnapshot.Values"/>):</b></para>
    /// <code>
    /// snapshot.Values["bodies"] = List&lt;object?&gt;  // one entry per celestial body
    ///   each entry = Dictionary&lt;string, object?&gt; {
    ///     "name":                string  : body name (e.g. "Kerbin")
    ///     "index":                int     : this body's position in the list (stable per session)
    ///     "parentIndex":          int     : index of the body it orbits; OMITTED (or explicit null)
    ///                                        for the root star: never a sentinel like -1
    ///     "radius":               double  : mean radius, metres
    ///     "sma":                  double  : semi-major axis, metres
    ///     "ecc":                  double  : eccentricity
    ///     "inc":                  double  : inclination, degrees
    ///     "lan":                  double  : longitude of ascending node, degrees
    ///     "argPe":                double  : argument of periapsis, degrees
    ///     "meanAnomalyAtEpoch":   double  : mean anomaly at epoch, radians
    ///     "epoch":                double  : epoch UT, seconds
    ///   }
    /// </code>
    /// The seven orbital-element keys (everything but name/index/parentIndex/
    /// radius) are meaningless for the root star and may be omitted there,
    /// <see cref="BuildSystemBodies"/> ignores them whenever
    /// <c>parentIndex</c> is absent, regardless of what else is present.
    /// Any field may be omitted (or explicitly <c>null</c>) when the live
    /// game genuinely doesn't have the value yet; <see cref="BuildSystemBodies"/>
    /// maps that to <c>null</c> in the output, never a sentinel. Numbers may
    /// arrive as any boxed CLR numeric type (<c>int</c>/<c>long</c>/<c>float</c>/
    /// <c>double</c>) from a live <c>KspHost</c>, or uniformly as <c>double</c>
    /// after a <see cref="RecordedSessionCodec"/> JSON round-trip (the
    /// <see cref="ReplayKspHost"/> path): both are accepted.
    ///
    /// <para><b>The <c>trackingStation.bodies</c> payload this produces</b> (a plain
    /// <c>Dictionary&lt;string, object?&gt;</c> / <c>List&lt;object?&gt;</c> /
    /// scalar tree: the exact shape <c>Sitrep.Contract.Serialization.JsonWriter.AppendValue</c>
    /// already walks, so it drops straight into a
    /// <c>StreamData&lt;object?&gt;.Payload</c> and serializes via the
    /// existing <c>EnvelopeCodec.WriteStreamData</c> with no writer changes):
    /// </para>
    /// <code>
    /// {
    ///   "bodies": [
    ///     {
    ///       "name":        string | null,
    ///       "index":       int,
    ///       "parentIndex": int | null,       // null ONLY for the root star
    ///       "radius":      double | null,
    ///       "orbit": {                        // null ONLY for the root star
    ///         "sma": double|null, "ecc": double|null, "inc": double|null,
    ///         "lan": double|null, "argPe": double|null,
    ///         "meanAnomalyAtEpoch": double|null, "epoch": double|null
    ///       } | null,
    ///       // deliberately NO "eccentricAnomaly" field: see O-1 above.
    ///       "horizon": {                      // present on EVERY body, root included
    ///         "kind": int, "trajectoryKind": int, "untilUt": double|null
    ///       }
    ///     },
    ///     ...
    ///   ]
    /// }
    /// </code>
    /// <para><c>horizon</c> is the one key here that does not come off the raw
    /// snapshot: how far a body's elements reach is a statement about the
    /// physics, and only whoever propagates them can make it. It arrives
    /// through <see cref="SetBodyHorizonSource"/>, and with nothing installed
    /// says unbounded and analytic, which is the whole truth about a body under
    /// stock.</para>
    /// </summary>
    public static class SystemViewProvider
    {
        /// <summary>The typed stream topic this provider feeds.</summary>
        public const string Topic = "trackingStation.bodies";

        /// <summary>The tracking station's catalog, every object a command centre knows of: see <see cref="BuildTrackingStationCatalog"/>.</summary>
        public const string CatalogTopic = "trackingStation.catalog";

        /// <summary>The namespace of each craft's own Topics as a command centre last heard them: <c>trackingStation.vessel.&lt;guid&gt;.link</c> and <c>.resources</c>.</summary>
        public const string VesselPrefix = "trackingStation.vessel.";

        /// <summary>The <c>target.available</c> channel: see <see cref="BuildTargetAvailable"/>.</summary>
        public const string TargetAvailableTopic = "target.available";

        /// <summary>
        /// The R6 revert-availability capture-add: whether the two stock
        /// in-flight "revert" actions are currently available, split out
        /// cheaply here (rather than waiting on the large space-center
        /// provider) so LaunchDirector can gate its revert controls. Feeds the
        /// <c>ksp.revertAvailability</c> Topic; see
        /// <see cref="BuildRevertAvailability"/>.
        /// </summary>
        public const string RevertTopic = "ksp.revertAvailability";

        /// <summary>The <c>ksp.activeVessel</c> channel: see <see cref="BuildActiveVessel"/>.</summary>
        public const string ActiveVesselTopic = "ksp.activeVessel";

        /// <summary>The <c>ksp.switchableVessels</c> channel: see <see cref="BuildSwitchableVessels"/>.</summary>
        public const string SwitchableVesselsTopic = "ksp.switchableVessels";

        /// <summary>
        /// The <c>game.dlc</c> capability channel, which KSP expansions are
        /// installed (Breaking Ground / Making History). A ground-side,
        /// scene-independent game fact (the <c>Meta.Dlc</c> path), so a widget
        /// can tell "no DLC" apart from "DLC present, nothing deployed yet."
        /// See <see cref="BuildGameDlc"/>.
        /// </summary>
        public const string DlcTopic = "game.dlc";

        /// <summary>
        /// Maps <paramref name="snapshot"/>'s raw <c>"bodies"</c> value (see
        /// the class doc for the encoding) to the clean <c>trackingStation.bodies</c>
        /// payload. Returns <c>null</c> (not an empty-bodies payload) when
        /// the snapshot doesn't carry a <c>"bodies"</c> list at all (e.g. no
        /// sample has landed yet), so a caller can distinguish "no data yet"
        /// from "zero bodies reported."
        /// </summary>
        public static object? BuildSystemBodies(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null)
            {
                return null;
            }

            if (!snapshot.Values.TryGetValue("bodies", out var rawBodies) || !(rawBodies is IEnumerable<object?> rawList))
            {
                return null;
            }

            var bodies = new List<object?>();
            var i = 0;
            foreach (var rawEntry in rawList)
            {
                if (rawEntry is IDictionary<string, object?> rawBody)
                {
                    bodies.Add(BuildBody(rawBody, i, snapshot.Ut));
                }
                i++;
            }

            return new Dictionary<string, object?>
            {
                ["bodies"] = bodies,
                ["solarLuminosity"] = GetDouble(snapshot.Values, "solarLuminosity"),
                ["spaceTemperature"] = GetDouble(snapshot.Values, "spaceTemperature"),
            };
        }

        /// <summary>
        /// How far a body's published elements may be carried forward, asked of
        /// whoever propagates them.
        ///
        /// <para>A delegate over plain contract types rather than the provider itself,
        /// the same shape and for the same reason as
        /// <c>VesselViewProvider.SetHorizonSource</c>: this class never links the
        /// propagation assembly, and nothing here can branch on which provider
        /// won.</para>
        ///
        /// <para>It takes the body index and not the catalogue, because the bound is a
        /// local property of one body: measured against the stock system's own
        /// geometry, a moon of Jool is off by a hundred metres inside five minutes
        /// where a planet holds for most of a day, so anything answering once for the
        /// catalogue would be answering a question it cannot see.</para>
        /// </summary>
        private static Func<int, double, PropagationHorizon>? _bodyHorizonSource;

        /// <summary>Installs the body-horizon resolver, or clears it with null; see <see cref="_bodyHorizonSource"/>.</summary>
        public static void SetBodyHorizonSource(Func<int, double, PropagationHorizon>? resolver)
        {
            _bodyHorizonSource = resolver;
        }

        /// <summary>
        /// A body's orbit restated by whoever propagates it, given the game's
        /// elements and the instant they were read at; null keeps the game's.
        /// A delegate for the same reason as <see cref="_bodyHorizonSource"/>.
        /// </summary>
        private static Func<int, OrbitElements, double, OrbitElements?>? _bodyOrbitSource;

        /// <summary>Installs the body-orbit resolver, or clears it with null; see <see cref="_bodyOrbitSource"/>.</summary>
        public static void SetBodyOrbitSource(Func<int, OrbitElements, double, OrbitElements?>? resolver)
        {
            _bodyOrbitSource = resolver;
        }

        /// <summary>
        /// A body's orbit block, restated where the resolver answers. Inclination and
        /// the ascending node are the plane the body is in and are published as read.
        /// An orbit with any element unread is published as it was read.
        /// </summary>
        private static Dictionary<string, object?> BuildBodyOrbit(
            IDictionary<string, object?> raw, int index, double sampleUt)
        {
            var source = _bodyOrbitSource;
            double? sma = GetDouble(raw, "sma"), ecc = GetDouble(raw, "ecc"), inc = GetDouble(raw, "inc"),
                lan = GetDouble(raw, "lan"), argPe = GetDouble(raw, "argPe"),
                anomaly = GetDouble(raw, "meanAnomalyAtEpoch"), epoch = GetDouble(raw, "epoch"),
                parentMu = GetDouble(raw, "mu");
            if (source == null || sma == null || ecc == null || inc == null || lan == null || argPe == null
                || anomaly == null || epoch == null || parentMu == null)
            {
                return BuildOrbit(raw);
            }

            OrbitElements? restated;
            try
            {
                restated = source(index, OrbitElements.FromKspDegrees(
                    sma.Value, ecc.Value, inc.Value, lan.Value, argPe.Value, anomaly.Value, epoch.Value, parentMu.Value),
                    sampleUt);
            }
            catch (Exception)
            {
                return BuildOrbit(raw);
            }
            return BuildOrbit(raw, restated);
        }

        /// <summary>
        /// The horizon and shape this body's elements carry.
        ///
        /// <para>With no resolver installed: <c>Analytic</c> and <c>Unbounded</c>, and
        /// under stock that is the whole truth rather than a stand-in. A body rides a
        /// fixed conic about a fixed parent, so where it is at a UT is a published
        /// fact a client computes on demand at whatever instant it is drawing; there
        /// is nothing to propagate and so nothing to bound. Both halves are stated,
        /// because <c>Unspecified</c> is what a producer that forgot would send and
        /// that has to stay distinguishable.</para>
        ///
        /// <para>A resolver that faults or answers null gets <c>Unspecified</c> on
        /// both halves, for the reason the vessel side gets it: an install that has a
        /// backend and whose backend broke has told us neither the reach nor the
        /// shape, and answering <c>Analytic</c> there would be a positive claim that
        /// the save runs two-body physics, made on the strength of an
        /// exception.</para>
        /// </summary>
        private static PropagationHorizon BodyHorizon(int bodyIndex, double sampleUt)
        {
            var source = _bodyHorizonSource;
            if (source == null)
            {
                return new PropagationHorizon
                {
                    Kind = PropagationHorizonKind.Unbounded,
                    TrajectoryKind = TrajectoryKind.Analytic,
                };
            }

            try
            {
                return source(bodyIndex, sampleUt) ?? UnknownHorizon();
            }
            catch (Exception)
            {
                // A resolver fault must not cost the whole catalogue, and must not be
                // paid for with a claim about the physics either.
                return UnknownHorizon();
            }
        }

        private static PropagationHorizon UnknownHorizon() =>
            new PropagationHorizon
            {
                Kind = PropagationHorizonKind.Unspecified,
                TrajectoryKind = TrajectoryKind.Unspecified,
            };

        private static Dictionary<string, object?> BuildBody(
            IDictionary<string, object?> raw, int fallbackIndex, double sampleUt)
        {
            var index = GetInt(raw, "index") ?? fallbackIndex;
            var parentIndex = GetInt(raw, "parentIndex");

            return new Dictionary<string, object?>
            {
                ["name"] = GetString(raw, "name"),
                ["index"] = index,
                ["parentIndex"] = parentIndex,
                ["radius"] = GetDouble(raw, "radius"),
                // Orbit is meaningless for the root star (no parent), suppress it
                // entirely rather than emit junk elements, per the fix for the
                // legacy "sun has a bogus orbit" wart.
                ["orbit"] = parentIndex.HasValue ? BuildBodyOrbit(raw, index, sampleUt) : null,
                // How far those elements reach, in the same words a craft's do. The
                // root star has no orbit and gets the horizon anyway: a payload where
                // the field appears on some bodies and not others reads as a producer
                // that forgot on the rest.
                ["horizon"] = VesselViewProvider.ToWire(BodyHorizon(index, sampleUt)),
                // Almanac enrichment field set.
                // The four the GAME is the authority for ride the wire, because
                // the client rebuilding them off gravParameter cost more than
                // the bytes it saved: four widgets each rebuilt them per frame,
                // and the hill-sphere reconstruction did not match KSP's own
                // formula. See the contract's BodyEntry doc for the full list,
                // and for what stays client-side and why.
                ["gravParameter"] = GetDouble(raw, "gravParameter"),
                ["mass"] = GetDouble(raw, "mass"),
                ["surfaceGravity"] = GetDouble(raw, "geeASL"),
                ["hillSphere"] = GetDouble(raw, "hillSphere"),
                ["sphereOfInfluence"] = GetDouble(raw, "sphereOfInfluence"),
                ["rotationPeriod"] = GetDouble(raw, "rotationPeriod"),
                /* The phase the period's rate is measured from. The raw dict has
                   carried it since G-2 and this mapping dropped it, which left a
                   client able to say how fast a body turns and not where it is
                   pointing: every surface coordinate on the wire was unplaceable. */
                ["initialRotation"] = GetDouble(raw, "initialRotation"),
                ["tidallyLocked"] = GetBool(raw, "tidallyLocked"),
                ["hasOcean"] = GetBool(raw, "hasOcean"),
                ["highestTerrain"] = GetDouble(raw, "highestTerrain"),
                ["description"] = GetString(raw, "description"),
                ["isHome"] = GetBool(raw, "isHome"),
                ["visited"] = GetBool(raw, "visited"),
                // Nested atmosphere object: null when the body is airless, so a
                // client tells "airless" apart from "no data" (same null-not-
                // sentinel discipline the orbit block uses for the root star).
                ["atmosphere"] = BuildAtmosphere(raw),
                ["thermal"] = BuildBodyThermal(raw),
            };
        }

        /// <summary>
        /// The nested <c>thermal</c> object from the raw body dict's flat thermal
        /// keys, or null when the body carries none. Each curve is unflattened from
        /// time, value, in tangent, out tangent; a tangent is the curve's change over
        /// one unit of its time, which is the slope each key carries.
        /// </summary>
        private static Dictionary<string, object?>? BuildBodyThermal(IDictionary<string, object?> raw)
        {
            var emissivity = GetDouble(raw, "thermalEmissivity");
            var albedo = GetDouble(raw, "thermalAlbedo");
            var day = GetDouble(raw, "thermalSolarDayLength");
            var core = GetDouble(raw, "thermalCoreTemperatureOffset");
            if (emissivity == null || albedo == null || day == null || core == null)
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["emissivity"] = emissivity,
                ["albedo"] = albedo,
                ["solarDayLength"] = day,
                ["coreTemperatureOffset"] = core,
                ["seaLevelTemperature"] = GetDouble(raw, "thermalSeaLevelTemperature"),
                ["latitudeTemperatureBias"] = CurveKeys(raw, "thermalLatitudeBias", BuildAngleTemperatureKey),
                ["latitudeTemperatureSunMult"] = CurveKeys(raw, "thermalLatitudeSunMult", BuildAngleTemperatureKey),
                ["axialTemperatureSunBias"] = CurveKeys(raw, "thermalAxialSunBias", BuildAngleTemperatureKey),
                ["axialTemperatureSunMult"] = CurveKeys(raw, "thermalAxialSunMult", BuildAngleRatioKey),
                ["eccentricityTemperatureBias"] = CurveKeys(raw, "thermalEccentricityBias", BuildShareTemperatureKey),
            };
        }

        /// <summary>One key of a curve of temperature by angle.</summary>
        private static Dictionary<string, object?> BuildAngleTemperatureKey(double[] k, int i) => new Dictionary<string, object?>
        {
            ["angleDegrees"] = k[i], ["temperature"] = k[i + 1], ["inSlope"] = k[i + 2], ["outSlope"] = k[i + 3],
        };

        /// <summary>One key of a curve of a multiplier by angle.</summary>
        private static Dictionary<string, object?> BuildAngleRatioKey(double[] k, int i) => new Dictionary<string, object?>
        {
            ["angleDegrees"] = k[i], ["ratio"] = k[i + 1], ["inSlope"] = k[i + 2], ["outSlope"] = k[i + 3],
        };

        /// <summary>One key of a curve of temperature by a share from 0 to 1.</summary>
        private static Dictionary<string, object?> BuildShareTemperatureKey(double[] k, int i) => new Dictionary<string, object?>
        {
            ["share"] = k[i], ["temperature"] = k[i + 1], ["inSlope"] = k[i + 2], ["outSlope"] = k[i + 3],
        };

        /// <summary>A curve's keys, unflattened from time, value, in tangent, out tangent, each built by <paramref name="key"/>.</summary>
        private static List<object?> CurveKeys(IDictionary<string, object?> raw, string field, Func<double[], int, Dictionary<string, object?>> key)
        {
            var keys = new List<object?>();
            var numbers = GetDoubleArray(raw, field);
            if (numbers == null)
            {
                return keys;
            }

            for (var i = 0; i + 3 < numbers.Length; i += 4)
            {
                keys.Add(key(numbers, i));
            }
            return keys;
        }

        /// <summary>
        /// Assembles the nested <c>atmosphere</c> object from the raw body dict's
        /// flat atmosphere keys, or returns <c>null</c> when the body has no
        /// atmosphere (<c>hasAtmosphere</c> not <c>true</c>): the client then
        /// renders "None" rather than an empty descriptor.
        /// </summary>
        private static Dictionary<string, object?>? BuildAtmosphere(IDictionary<string, object?> raw)
        {
            if (GetBool(raw, "hasAtmosphere") != true)
            {
                return null;
            }

            /*
             * Both halves of the profile or neither: an altitude list without
             * its pressures describes nothing, and a client pairing them by
             * index would read past the end of one of them.
             */
            var altitudes = GetDoubleArray(raw, "atmospherePressureAltitudes");
            var pressures = GetDoubleArray(raw, "atmospherePressureSamples");
            var paired = altitudes != null && pressures != null && altitudes.Length == pressures.Length;

            return new Dictionary<string, object?>
            {
                ["depth"] = GetDouble(raw, "atmosphereDepth"),
                ["hasOxygen"] = GetBool(raw, "atmosphereHasOxygen"),
                ["seaLevelPressure"] = GetDouble(raw, "atmosphereSeaLevelPressure"),
                ["pressureAltitudes"] = paired ? altitudes : null,
                ["pressures"] = paired ? pressures : null,
            };
        }

        /// <summary>
        /// An orbit block as read, or with the elements of <paramref name="restated"/>
        /// in place of the ones that move when a conic is restated about another mass.
        /// </summary>
        private static Dictionary<string, object?> BuildOrbit(
            IDictionary<string, object?> raw, OrbitElements? restated = null)
        {
            var orbit = new Dictionary<string, object?>
            {
                ["sma"] = GetDouble(raw, "sma"),
                ["ecc"] = GetDouble(raw, "ecc"),
                ["inc"] = GetDouble(raw, "inc"),
                ["lan"] = GetDouble(raw, "lan"),
                ["argPe"] = GetDouble(raw, "argPe"),
                ["meanAnomalyAtEpoch"] = GetDouble(raw, "meanAnomalyAtEpoch"),
                ["epoch"] = GetDouble(raw, "epoch"),
                // NO "eccentricAnomaly": the old fork's orbit-patch formatter
                // assigns that key the body's ECCENTRICITY (a confirmed
                // copy-paste bug; see the legacy-API issue catalogue's O-1). If a real
                // anomaly is ever needed, compute it correctly under its own
                // name rather than resurrect this one.
            };
            if (restated is OrbitElements about)
            {
                orbit["sma"] = about.Sma;
                orbit["ecc"] = about.Ecc;
                orbit["argPe"] = about.ArgPe * 180.0 / Math.PI;
                orbit["meanAnomalyAtEpoch"] = about.MeanAnomalyAtEpoch;
                orbit["epoch"] = about.Epoch;
                orbit["orbitGravParameter"] = about.Mu;
            }
            return orbit;
        }

        /// <summary>
        /// Maps <paramref name="snapshot"/>'s raw <c>"vessels"</c> list
        /// (<c>Gonogo.KSP.KspHost.BuildVesselRosterEntry</c>'s shape: id/
        /// name/vesselType/situation/mainBody/crewCount/crewCapacity/
        /// commsConnected/commsControlSource/commsRouteHops/sma..epoch, primitives only) to
        /// the <c>trackingStation.catalog</c> payload: <c>{ "entries": [ { vesselId,
        /// name, vesselType, situation, bodyIndex, landedAt, latitude, longitude, crewCount, crewCapacity,
        /// commsConnected, commsControlSource, commsRouteHops, orbit }, ... ] }</c>, with every
        /// field a centre sets on its own catalog present as null. Follows
        /// <see cref="BuildSystemBodies"/>'s own untyped-dict convention
        /// (no separate Sitrep.Contract POCO: this channel isn't
        /// vessel-scoped-provenance like the <c>vessel.*</c> family, it's a
        /// <c>system</c>-domain snapshot list, same shape class as
        /// <c>trackingStation.bodies</c>). Returns <c>null</c>: not an empty-roster
        /// payload: when the snapshot doesn't carry a <c>"vessels"</c> list
        /// at all (main menu / nothing loaded yet), same "no data yet" vs.
        /// "zero vessels" distinction <see cref="BuildSystemBodies"/> makes.
        /// A roster entry with no resolvable <c>id</c> is dropped, never
        /// emitted with a fabricated one (R1). The crew/comms fields carry
        /// through as typed <c>null</c> whenever the producer omitted them
        /// (an unreadable/unresolved per-vessel read); never a fabricated
        /// zero/false (VesselCatalog capture-add; see
        /// <see cref="CatalogEntry"/>'s own doc comments for the
        /// loaded-vs-proto crew read and the comms read's independence from
        /// <see cref="ICommsBackend"/>). <c>orbit</c> reuses <see cref="BuildOrbit"/>,
        /// the same routine <see cref="BuildBody"/> uses for
        /// <see cref="BodyEntry.Orbit"/>: null when the producer had no
        /// orbitDriver to read for this vessel.
        /// </summary>
        public static object? BuildTrackingStationCatalog(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null)
            {
                return null;
            }

            if (!snapshot.Values.TryGetValue("vessels", out var rawVessels) || !(rawVessels is IEnumerable<object?> rawList))
            {
                return null;
            }

            var vessels = new List<object?>();
            foreach (var rawEntry in rawList)
            {
                if (rawEntry is not IDictionary<string, object?> rawVessel)
                {
                    continue;
                }

                var id = GetString(rawVessel, "id");
                if (string.IsNullOrEmpty(id))
                {
                    // No stable subject id -- can't attribute this roster
                    // entry to anything (same R1 rule vessel.identity's
                    // BuildIdentity applies to the active vessel).
                    continue;
                }

                var mainBodyName = GetString(rawVessel, "mainBody");
                int? bodyIndex = mainBodyName != null ? SharedMappers.ResolveBodyIndex(snapshot, mainBodyName) : null;
                var controlSource = SharedMappers.ParseRosterCommsControlSource(GetString(rawVessel, "commsControlSource"));

                vessels.Add(new Dictionary<string, object?>
                {
                    ["vesselId"] = id,
                    ["name"] = GetString(rawVessel, "name") ?? "",
                    ["vesselType"] = (int)SharedMappers.ParseVesselType(GetString(rawVessel, "vesselType")),
                    ["situation"] = (int)SharedMappers.ParseSituation(GetString(rawVessel, "situation")),
                    ["bodyIndex"] = bodyIndex,
                    ["landedAt"] = GetString(rawVessel, "landedAt"),
                    ["latitude"] = GetDouble(rawVessel, "latitude"),
                    ["longitude"] = GetDouble(rawVessel, "longitude"),
                    ["crewCount"] = GetInt(rawVessel, "crewCount"),
                    ["crewCapacity"] = GetInt(rawVessel, "crewCapacity"),
                    ["commsConnected"] = GetBool(rawVessel, "commsConnected"),
                    ["commsControlSource"] = controlSource.HasValue ? (int)controlSource.Value : (int?)null,
                    ["commsRouteHops"] = GetInt(rawVessel, "commsRouteHops"),
                    // Same BuildOrbit routine BuildBody reuses for BodyEntry.Orbit.
                    // Presence keyed off "sma" (the producer omits every orbit key,
                    // never emits them as explicit nulls, when the vessel had no
                    // orbitDriver to read), so an absent orbit maps to null rather
                    // than an all-null OrbitEntry.
                    ["orbit"] = rawVessel.ContainsKey("sma") ? BuildOrbit(rawVessel) : null,
                    // How a centre learned this place, and its contact with the craft, are that centre's, set on its own catalog.
                    ["placeSource"] = null,
                    ["placeAsOfUt"] = null,
                    ["contact"] = null,
                    ["lastContactUt"] = null,
                    ["expectedReturnUt"] = null,
                    ["overdueAfterUt"] = null,
                    ["declaredLostUt"] = null,
                    ["crew"] = null,
                    ["endSource"] = null,
                    ["endedUt"] = null,
                    ["endKind"] = null,
                    ["crewDead"] = null,
                    ["crewMissing"] = null,
                    // Said by the camera providers where the craft is read, never here: see Comms.CraftCameraParts.
                    ["cameraPartIds"] = null,
                });
            }

            return new Dictionary<string, object?>
            {
                ["entries"] = vessels,
            };
        }

        /// <summary>
        /// Maps <paramref name="snapshot"/>'s raw <c>"targetAvailable"</c> group
        /// (<c>Gonogo.KSP.KspHost.BuildTargetAvailable</c>'s shape:
        /// <c>{ entries: [ { kind, name, vesselId?, bodyIndex?, partId?,
        /// vesselType?, situation?, distance?, isCurrent }, ... ] }</c>) to the
        /// <c>target.available</c> payload: the same wrapper-object convention
        /// as <see cref="BuildTrackingStationCatalog"/>. The producer classifies
        /// generically and emits the kind/type/situation as strings; this maps
        /// them to their contract enum ordinals (kind via
        /// <see cref="System.Enum.TryParse{TEnum}(string, out TEnum)"/> over the
        /// <see cref="TargetKind"/> names the producer emits), and passes the
        /// stable ids / distance / isCurrent through. Entries with no resolvable
        /// stable id per their kind are dropped (same rule
        /// <see cref="BuildTrackingStationCatalog"/> applies).
        /// </summary>
        public static object? BuildTargetAvailable(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null
                || !snapshot.Values.TryGetValue("targetAvailable", out var rawGroup)
                || rawGroup is not IDictionary<string, object?> group
                || !group.TryGetValue("entries", out var rawEntries)
                || rawEntries is not IEnumerable<object?> rawList)
            {
                return null;
            }

            var entries = new List<object?>();
            foreach (var rawEntry in rawList)
            {
                if (rawEntry is not IDictionary<string, object?> raw)
                {
                    continue;
                }

                if (!System.Enum.TryParse<TargetKind>(GetString(raw, "kind"), out var kind))
                {
                    kind = TargetKind.Other;
                }

                var vesselId = GetString(raw, "vesselId");
                var bodyIndex = GetInt(raw, "bodyIndex");
                var partId = (uint?)GetDouble(raw, "partId");

                // Drop an entry that lacks the stable id its kind requires --
                // it can't round-trip into vessel.target.set (same
                // never-a-fabricated-id rule as CatalogEntry).
                var hasStableId = kind switch
                {
                    TargetKind.Vessel => !string.IsNullOrEmpty(vesselId),
                    TargetKind.Part => !string.IsNullOrEmpty(vesselId) && partId.HasValue,
                    TargetKind.Body => bodyIndex.HasValue,
                    _ => true,
                };
                if (!hasStableId)
                {
                    continue;
                }

                var vesselTypeRaw = GetString(raw, "vesselType");
                var situationRaw = GetString(raw, "situation");

                entries.Add(new Dictionary<string, object?>
                {
                    ["kind"] = (int)kind,
                    ["name"] = GetString(raw, "name") ?? "",
                    ["vesselId"] = vesselId,
                    ["bodyIndex"] = bodyIndex,
                    ["partId"] = partId,
                    ["vesselType"] = vesselTypeRaw != null ? (int?)SharedMappers.ParseVesselType(vesselTypeRaw) : null,
                    ["situation"] = situationRaw != null ? (int?)SharedMappers.ParseSituation(situationRaw) : null,
                    ["distance"] = GetDouble(raw, "distance"),
                    ["isCurrent"] = GetBool(raw, "isCurrent") ?? false,
                    // A part is on a craft loaded beside this one, seen as it is. A body's place is not something learned.
                    ["source"] = kind == TargetKind.Part ? (int?)(int)TargetKnowledge.InRange : null,
                    ["asOfUt"] = kind == TargetKind.Part ? snapshot.Ut : (double?)null,
                    ["unchangedToUt"] = null,
                    ["via"] = null,
                    // Written by the capture only for a vessel within physics range, which the active vessel sees as it is.
                    ["orbit"] = raw.ContainsKey("sma") ? BuildOrbit(raw) : null,
                    ["orbitBodyIndex"] = raw.ContainsKey("sma") && GetString(raw, "mainBody") is string orbited
                        ? SharedMappers.ResolveBodyIndex(snapshot, orbited)
                        : null,
                });
            }

            return new Dictionary<string, object?>
            {
                ["entries"] = entries,
            };
        }

        /// <summary>
        /// The bare guids of the vessels the raw <c>"targetAvailable"</c> group
        /// marks as within physics range of the active vessel: loaded beside
        /// it, so seen as they are.
        /// </summary>
        public static HashSet<string> TargetsInRange(KspSnapshot? snapshot)
        {
            var near = new HashSet<string>(System.StringComparer.Ordinal);
            if (snapshot?.Values == null
                || !snapshot.Values.TryGetValue("targetAvailable", out var rawGroup)
                || rawGroup is not IDictionary<string, object?> group
                || !group.TryGetValue("entries", out var rawEntries)
                || rawEntries is not IEnumerable<object?> rawList)
            {
                return near;
            }
            foreach (var rawEntry in rawList)
            {
                if (rawEntry is IDictionary<string, object?> raw
                    && GetString(raw, "kind") == "Vessel"
                    && GetBool(raw, "inRange") == true
                    && GetString(raw, "vesselId") is string id)
                {
                    near.Add(id);
                }
            }
            return near;
        }

        /// <summary>
        /// Maps <paramref name="snapshot"/>'s raw <c>"revert"</c> group
        /// (<c>Gonogo.KSP.KspHost.BuildRevertAvailability</c>'s shape: two
        /// bools, <c>canRevertToEditor</c>/<c>canRevertToLaunch</c>, from the
        /// static <c>FlightDriver.CanRevertToPrelaunch</c>/
        /// <c>CanRevertToPostInit</c> flags KSP's own pause menu gates its
        /// revert buttons on) to the <c>ksp.revertAvailability</c> payload:
        /// <c>{ "canRevertToEditor": bool, "canRevertToLaunch": bool }</c>.
        /// Follows <see cref="BuildSystemBodies"/>'s untyped-dict convention (a
        /// scene-side game fact, not vessel-scoped provenance). Returns
        /// <c>null</c> (not an all-false payload) when the snapshot doesn't
        /// carry a <c>"revert"</c> group at all (not in the flight scene, so
        /// neither action exists), letting a caller tell "not in flight" apart
        /// from "in flight, revert genuinely unavailable" (both bools false). A
        /// present-but-partial group defaults each missing bool to
        /// <c>false</c>: never offer a revert we can't confirm is available.
        /// </summary>
        public static object? BuildRevertAvailability(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null)
            {
                return null;
            }

            if (!snapshot.Values.TryGetValue("revert", out var rawRevert) || !(rawRevert is IDictionary<string, object?> raw))
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["canRevertToEditor"] = SnapshotDict.GetBool(raw, "canRevertToEditor") ?? false,
                ["canRevertToLaunch"] = SnapshotDict.GetBool(raw, "canRevertToLaunch") ?? false,
            };
        }

        /// <summary>
        /// Maps <paramref name="snapshot"/>'s raw <c>"activeVessel"</c> group
        /// (<c>{ vesselId, name }</c>, from
        /// <c>Gonogo.KSP.KspHost.BuildActiveVessel</c>) to the
        /// <c>ksp.activeVessel</c> payload. Identity only: nothing here reads a
        /// position or a state, so it needs no link to the vessel. Returns
        /// <c>null</c> outside the flight scene, and when the group has no id.
        /// </summary>
        public static object? BuildActiveVessel(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null
                || !snapshot.Values.TryGetValue("activeVessel", out var rawGroup)
                || rawGroup is not IDictionary<string, object?> raw)
            {
                return null;
            }

            var vesselId = GetString(raw, "vesselId");
            if (string.IsNullOrEmpty(vesselId))
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["vesselId"] = vesselId,
                ["name"] = GetString(raw, "name") ?? "",
            };
        }

        /// <summary>
        /// The key of the raw <c>"activeVessel"</c> group naming the craft the one now flown came apart
        /// from as the game moved to it, by bare guid. Absent where the player chose the craft. It never
        /// reaches the wire.
        /// </summary>
        public const string CameApartFromKey = "cameApartFrom";

        /// <summary>The <see cref="CameApartFromKey"/> fact of <paramref name="snapshot"/>, or null.</summary>
        public static string? TryGetCameApartFrom(KspSnapshot? snapshot) =>
            snapshot?.Values != null
            && snapshot.Values.TryGetValue("activeVessel", out var rawGroup)
            && rawGroup is IDictionary<string, object?> raw
                ? GetString(raw, CameApartFromKey)
                : null;

        /// <summary>
        /// The id <see cref="BuildActiveVessel"/> names, or null where it names none. The game names the
        /// craft of a flight scene while the scene is still loading, before any reading of the craft exists.
        /// </summary>
        public static string? TryGetNamedActiveVesselId(KspSnapshot? snapshot) =>
            BuildActiveVessel(snapshot) is IDictionary<string, object?> named ? GetString(named, "vesselId") : null;

        /// <summary>
        /// Maps <paramref name="snapshot"/>'s raw <c>"switchable"</c> group (a
        /// list of <c>{ vesselId, name, vesselType }</c>, from
        /// <c>Gonogo.KSP.KspHost.BuildSwitchableVessels</c>) to the
        /// <c>ksp.switchableVessels</c> payload. Identity only: nothing here
        /// reads a position or a state, so the list needs no link to any
        /// vessel. Returns <c>null</c> when the snapshot carries no such group
        /// (outside the flight scene). An entry with no id is dropped, as it
        /// could not be switched to.
        /// </summary>
        public static object? BuildSwitchableVessels(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null
                || !snapshot.Values.TryGetValue("switchable", out var rawGroup)
                || rawGroup is not IEnumerable<object?> rawList)
            {
                return null;
            }

            var entries = new List<object?>();
            foreach (var rawEntry in rawList)
            {
                if (rawEntry is not IDictionary<string, object?> raw)
                {
                    continue;
                }

                var vesselId = GetString(raw, "vesselId");
                if (string.IsNullOrEmpty(vesselId))
                {
                    continue;
                }

                var vesselTypeRaw = GetString(raw, "vesselType");
                entries.Add(new Dictionary<string, object?>
                {
                    ["vesselId"] = vesselId,
                    ["name"] = GetString(raw, "name") ?? "",
                    ["vesselType"] = vesselTypeRaw != null ? (int?)SharedMappers.ParseVesselType(vesselTypeRaw) : null,
                });
            }

            return new Dictionary<string, object?> { ["entries"] = entries };
        }

        /// <summary>
        /// Maps <paramref name="snapshot"/>'s raw <c>"dlc"</c> value
        /// (<c>Gonogo.KSP.KspHost.BuildDlc</c>'s shape: two bools,
        /// <c>breakingGround</c>/<c>makingHistory</c>, from
        /// <c>ExpansionsLoader.IsExpansionInstalled</c>) to the
        /// <c>game.dlc</c> payload: <c>{ "breakingGround": bool,
        /// "makingHistory": bool }</c>. Follows <see cref="BuildSystemBodies"/>'s
        /// own untyped-dict convention (no vessel-scoped provenance: this is a
        /// <c>game</c>-domain capability snapshot, not the <c>vessel.*</c>
        /// family). Returns <c>null</c> (not an all-false payload) when the
        /// snapshot doesn't carry a <c>"dlc"</c> group at all (no sample has
        /// landed yet), so a caller distinguishes "no data yet" from "the DLC
        /// is genuinely absent" (both bools false). A present-but-partial group
        /// defaults each missing bool to <c>false</c> (an expansion the raw
        /// group didn't mention is treated as not installed), never null, the
        /// wire shape is two plain bools.
        /// </summary>
        public static object? BuildGameDlc(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null)
            {
                return null;
            }

            if (!snapshot.Values.TryGetValue("dlc", out var rawDlc) || !(rawDlc is IDictionary<string, object?> raw))
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["breakingGround"] = SnapshotDict.GetBool(raw, "breakingGround") ?? false,
                ["makingHistory"] = SnapshotDict.GetBool(raw, "makingHistory") ?? false,
            };
        }

        // Scalar readers live in the shared SnapshotDict, whose GetDouble maps a non-finite value to null.
        private static string? GetString(IDictionary<string, object?> raw, string key) => SnapshotDict.GetString(raw, key);
        private static int? GetInt(IDictionary<string, object?> raw, string key) => SnapshotDict.GetInt(raw, key);
        private static double? GetDouble(IDictionary<string, object?> raw, string key) => SnapshotDict.GetDouble(raw, key);
        private static bool? GetBool(IDictionary<string, object?> raw, string key) => SnapshotDict.GetBool(raw, key);
        private static double[]? GetDoubleArray(IDictionary<string, object?> raw, string key) => SnapshotDict.GetDoubleArray(raw, key);
    }
}
