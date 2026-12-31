using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host.Crash
{
    /// <summary>
    /// Channel topic ids for the crash event stream, the single "last
    /// notable crash" record plus its boolean "have we ever recorded one"
    /// companion. Both ride <c>Delivery.ReliableOrdered</c> (the event lane:
    /// every value delivered, in order, replayed to a late subscriber via the
    /// emitter's keyframe-on-subscribe), which is what makes <c>lastCrash</c>
    /// sticky across a station reconnect.
    /// </summary>
    public static class CrashTopics
    {
        public const string LastCrashTopic = "crash.lastCrash";
        public const string HasRecentTopic = "crash.hasRecent";
    }

    /// <summary>
    /// One part lost in a crash: the plain, KSP-free counterpart to
    /// <c>Sitrep.Contract.CrashPartLost</c>, filled by the KSP-facing producer
    /// and flattened to a dictionary by <see cref="CrashPayload.Build"/>.
    /// Named distinctly from the contract POCO so a file importing both
    /// namespaces has no ambiguity.
    /// </summary>
    public sealed class LostPart
    {
        public long PartId;
        public string PartName = "";
        public string PartTitle = "";
        public string Msg = "";
    }

    /// <summary>
    /// Per-flight statistics accumulated up to the crash, the plain value
    /// bundle <see cref="FlightStatsTracker.Snapshot"/> produces and
    /// <see cref="CrashPayload.Build"/> flattens. Field-for-field the
    /// <c>flightStats</c> object in the wire fixtures.
    /// </summary>
    public struct FlightStats
    {
        public int? KerbalsKilled;
        public int? PartsLost;
        public string FlightEndMode;
        public double? HighestSpeedOverLand;
        public bool MissionEnd;
        public double? HighestGee;
        public double? HighestAltitude;
        public double? TotalDistance;
        public double? MissionTime;
        public double? HighestSpeed;
        public double? GroundDistance;
        public bool? LiftOff;
    }

    /// <summary>
    /// The plain, KSP-free crash record the producer assembles from live KSP
    /// on the main thread, then hands to <see cref="CrashPayload.Build"/> off
    /// the main thread. Holds no live KSP object references, so it is safe to
    /// carry across threads.
    /// </summary>
    public sealed class CrashCapture
    {
        public string VesselId = "";
        public string EventKind = "";
        public string What = "";
        public string VesselType = "";
        public string Msg = "";
        public double Latitude;
        public double Longitude;
        public List<LostPart> PartsLost = new List<LostPart>();
        public string Body = "";
        public FlightStats FlightStats;
        public string VesselName = "";
        public List<string> Events = new List<string>();
        public List<string> KerbalsKilled = new List<string>();
        public string Situation = "";
        public List<string> CrewAboard = new List<string>();
        public double Altitude;
        public double Ut;

        /// <summary>True once this record has been published, so a late change republishes it.</summary>
        public bool Published;

        /// <summary>True when the player was flying the vessel as it died.</summary>
        public bool Flown;

        /// <summary>Parts the vessel carried earlier and shed before it was reported, not yet known destroyed.</summary>
        public List<LostPart> ShedParts = new List<LostPart>();

        /// <summary>
        /// Folds in what the vessel was last seen carrying. Whatever the game no longer lists
        /// when it reports the vessel destroyed (parts already broken off, crew already killed)
        /// is still part of what the crash cost. The last roster only widens who was aboard: a kerbal
        /// counts as killed on the game's own death report, since a pod that separated or a kerbal on
        /// EVA is on that roster and alive.
        /// </summary>
        public void Reconcile(
            IReadOnlyList<LostPart> lastSeenParts,
            IReadOnlyList<string> lastSeenCrew,
            IReadOnlyList<string> killedNames,
            IEnumerable<LostPart>? everSeenParts = null,
            IReadOnlyCollection<long>? destroyedDebrisIds = null)
        {
            foreach (var part in everSeenParts ?? new LostPart[0])
            {
                if (PartsLost.Exists(p => p.PartId == part.PartId))
                {
                    continue;
                }
                if (destroyedDebrisIds != null && System.Linq.Enumerable.Contains(destroyedDebrisIds, part.PartId))
                {
                    PartsLost.Add(part);
                    continue;
                }
                if (!ShedParts.Exists(p => p.PartId == part.PartId))
                {
                    ShedParts.Add(part);
                }
            }
            foreach (var part in lastSeenParts)
            {
                if (!PartsLost.Exists(p => p.PartId == part.PartId))
                {
                    PartsLost.Add(part);
                }
            }
            foreach (var name in lastSeenCrew)
            {
                AddAboard(name);
            }
            foreach (var name in killedNames)
            {
                AddAboard(name);
                if (!string.IsNullOrEmpty(name) && !KerbalsKilled.Contains(name))
                {
                    KerbalsKilled.Add(name);
                }
            }
        }

        /// <summary>
        /// Counts parts the vessel shed earlier as lost when the game reports them destroyed as debris
        /// after this record was built. Returns true when the record changed.
        /// </summary>
        public bool NoteDebrisDestroyed(IEnumerable<LostPart> destroyed)
        {
            var changed = false;
            foreach (var part in destroyed)
            {
                var shed = ShedParts.Find(p => p.PartId == part.PartId);
                if (shed != null && !PartsLost.Exists(p => p.PartId == part.PartId))
                {
                    ShedParts.Remove(shed);
                    PartsLost.Add(shed);
                    changed = true;
                }
            }
            return changed;
        }

        /// <summary>
        /// Records a kerbal the game reported killed after this record was built, which stock does
        /// on a splashdown: the vessel is destroyed first and the crew-killed report follows. Returns
        /// true when the record changed, so a record already published is published again.
        /// </summary>
        public bool NoteKilled(string name, string eventLine)
        {
            if (string.IsNullOrEmpty(name) || KerbalsKilled.Contains(name))
            {
                return false;
            }
            AddAboard(name);
            KerbalsKilled.Add(name);
            if (!string.IsNullOrEmpty(eventLine))
            {
                Events.Add(eventLine);
            }
            return true;
        }

        /// <summary>
        /// Counts in a piece that broke off this craft and was destroyed: its parts, and the crew
        /// who were in it. Returns true when the record changed.
        /// </summary>
        public bool TakeIn(CrashCapture piece)
        {
            var changed = false;
            foreach (var part in piece.PartsLost)
            {
                if (!PartsLost.Exists(p => p.PartId == part.PartId))
                {
                    ShedParts.RemoveAll(p => p.PartId == part.PartId);
                    PartsLost.Add(part);
                    changed = true;
                }
            }
            foreach (var name in piece.CrewAboard)
            {
                changed |= !CrewAboard.Contains(name);
                AddAboard(name);
            }
            foreach (var name in piece.KerbalsKilled)
            {
                changed |= NoteKilled(name, name + " was killed.");
            }
            return changed;
        }

        private void AddAboard(string name)
        {
            if (!string.IsNullOrEmpty(name) && !CrewAboard.Contains(name))
            {
                CrewAboard.Add(name);
            }
        }

        /// <summary>
        /// Names the impact that caused the death as its cause. The part that broke is put first in
        /// <see cref="PartsLost"/>, and every part the craft still had when it died stays on the list: the
        /// craft was lost whole, not the one part that hit first.
        /// </summary>
        public void NameCause(string eventKind, string what, string msg, LostPart part)
        {
            EventKind = eventKind;
            What = what;
            Msg = msg;
            PartsLost.RemoveAll(p => p.PartId == part.PartId);
            PartsLost.Insert(0, part);
        }
    }

    /// <summary>
    /// Pure crash-record logic, factored out of the KSP-facing
    /// <c>Gonogo.KSP.CrashUplink</c> exactly as <c>Sitrep.Host.Comms.SignalDelay</c>
    /// is factored out of <c>CommsCoreUplink</c>, no KSP/Unity references, so
    /// it is headless-testable. Owns the source-side relevance filter and the
    /// wire-dictionary assembly.
    /// </summary>
    public static class CrashPayload
    {
        /// <summary>
        /// Source-side relevance gate (the <c>crash.lastCrash filters debris
        /// at source</c> rule): a crash record is published only for a real
        /// craft. Debris destruction, a discarded flag, and an Unknown
        /// vessel type would otherwise clobber the single "last notable crash"
        /// slot, so they are dropped here, in the producer, before publish,
        /// the consumers deliberately trust whatever arrives. The wire carries
        /// the <c>VesselType</c> enum's string name.
        /// </summary>
        public static bool ShouldPublish(string? vesselType) =>
            vesselType != "Debris" && vesselType != "Flag" && vesselType != "Unknown";

        /// <summary>
        /// What the vessel hit, as the impact event names it. Stock fills the name with
        /// "an unidentified object" when the event carries none, which is no name, so it reads
        /// as empty.
        /// </summary>
        public static string CollidedWith(string? name) =>
            string.Equals(name, "an unidentified object", System.StringComparison.OrdinalIgnoreCase) ? "" : name ?? "";

        // A count the tracker did not observe is null, but a list this very record carries
        // is a floor: it cannot have lost fewer than it names.
        private static int? AtLeast(int? counted, int listed) =>
            listed > 0 ? System.Math.Max(counted ?? 0, listed) : counted;

        /// <summary>Flattens the <c>crash.hasRecent</c> payload to the dictionary <see cref="Sitrep.Contract.Serialization.JsonWriter"/> serializes.</summary>
        public static Dictionary<string, object?> ToWire(CrashRecent recent) =>
            new Dictionary<string, object?> { ["recent"] = recent.Recent };

        /// <summary>
        /// Flattens a <see cref="CrashCapture"/> to the nested
        /// <c>Dictionary&lt;string, object?&gt;</c> / <c>List&lt;object?&gt;</c>
        /// graph <see cref="Sitrep.Contract.Serialization.JsonWriter"/> serializes.
        /// Key order mirrors the wire fixtures so the produced shape reads
        /// identically to the captured payloads.
        /// </summary>
        public static Dictionary<string, object?> Build(CrashCapture c)
        {
            var partsLost = new List<object?>(c.PartsLost.Count);
            foreach (var p in c.PartsLost)
            {
                partsLost.Add(new Dictionary<string, object?>
                {
                    ["partId"] = p.PartId,
                    ["partName"] = p.PartName,
                    ["partTitle"] = p.PartTitle,
                    ["msg"] = p.Msg,
                });
            }

            var stats = c.FlightStats;
            var flightStats = new Dictionary<string, object?>
            {
                ["kerbalsKilled"] = AtLeast(stats.KerbalsKilled, c.KerbalsKilled.Count),
                ["partsLost"] = AtLeast(stats.PartsLost, c.PartsLost.Count),
                ["flightEndMode"] = stats.FlightEndMode ?? "",
                ["highestSpeedOverLand"] = stats.HighestSpeedOverLand,
                ["missionEnd"] = stats.MissionEnd,
                ["highestGee"] = stats.HighestGee,
                ["highestAltitude"] = stats.HighestAltitude,
                ["totalDistance"] = stats.TotalDistance,
                ["missionTime"] = stats.MissionTime,
                ["highestSpeed"] = stats.HighestSpeed,
                ["groundDistance"] = stats.GroundDistance,
                ["liftOff"] = stats.LiftOff,
            };

            return new Dictionary<string, object?>
            {
                ["vesselId"] = c.VesselId,
                ["eventKind"] = c.EventKind,
                ["what"] = c.What,
                ["vesselType"] = c.VesselType,
                ["msg"] = c.Msg,
                ["latitude"] = c.Latitude,
                ["longitude"] = c.Longitude,
                ["partsLost"] = partsLost,
                ["body"] = c.Body,
                ["flightStats"] = flightStats,
                ["vesselName"] = c.VesselName,
                ["events"] = new List<object?>(c.Events),
                ["kerbalsKilled"] = new List<object?>(c.KerbalsKilled),
                ["situation"] = c.Situation,
                ["crewAboard"] = new List<object?>(c.CrewAboard),
                ["altitude"] = c.Altitude,
                ["ut"] = c.Ut,
            };
        }
    }
}
