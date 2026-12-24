using System;
using System.Collections.Generic;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// The crew roster, science archive and mission as the home centre knows
    /// them: each is the game's own list with what a craft did left out until
    /// home has word of that craft. See <see cref="HomeWordRows"/> for the rule.
    /// </summary>
    public sealed class HomeNews
    {
        private const int Available = 0;
        private const int Assigned = 1;
        private const string MissionKey = "mission";

        private readonly HomeWordRows _crew = new HomeWordRows();
        private readonly HomeWordRows _science = new HomeWordRows();
        private readonly HomeWordRows _mission = new HomeWordRows();
        private readonly Dictionary<string, string> _scienceFrom = new Dictionary<string, string>(StringComparer.Ordinal);
        private Dictionary<string, string> _aboard = new Dictionary<string, string>(StringComparer.Ordinal);
        private int _heldActiveCrew;

        /// <summary>The craft was recovered, so everything it did is in hand.</summary>
        public void Recovered(string vesselId)
        {
            _crew.Recovered(vesselId);
            _science.Recovered(vesselId);
            _mission.Recovered(vesselId);
        }

        /// <summary>The craft that sent in the science the game has just credited to a subject.</summary>
        public void ScienceFrom(string subjectId, string vesselId) => _scienceFrom[subjectId] = vesselId;

        /// <summary>
        /// The hired crew. <paramref name="aboard"/> names the craft each kerbal
        /// is aboard now; a change is put down to the craft they were aboard the
        /// time before, so a launch from the space centre is not held.
        /// </summary>
        public List<object?> CrewRoster(
            List<object?> rows,
            IReadOnlyDictionary<string, string> aboard,
            double ut,
            HomeReach reach)
        {
            var published = _crew.AsHomeKnows(
                Keyed(rows, "name"),
                name => _aboard.TryGetValue(name, out var craft) ? craft : null,
                ut,
                reach);

            var next = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var pair in aboard)
            {
                next[pair.Key] = pair.Value;
            }
            _aboard = next;
            _heldActiveCrew = Active(published) - Active(rows);
            return new List<object?>(published);
        }

        /// <summary>The active crew count as home knows it, from the game's own count.</summary>
        public int ActiveCrew(int gameCount) => gameCount + _heldActiveCrew;

        /// <summary>The R&amp;D archive. <paramref name="flownId"/> is the craft being flown, or null.</summary>
        public List<object?> ScienceArchive(
            List<object?> rows,
            string? flownId,
            double ut,
            HomeReach reach) =>
            new List<object?>(_science.AsHomeKnows(
                Keyed(rows, "subjectId"),
                id => _scienceFrom.TryGetValue(id, out var craft) ? craft : flownId,
                ut,
                reach));

        /// <summary>The mission being played, which only the craft being flown moves on.</summary>
        public Dictionary<string, object?>? Mission(
            Dictionary<string, object?> mission,
            string? flownId,
            double ut,
            HomeReach reach)
        {
            var published = _mission.AsHomeKnows(
                new[] { new KeyValuePair<string, Dictionary<string, object?>>(MissionKey, mission) },
                _ => flownId,
                ut,
                reach);
            return published.Count == 0 ? null : published[0];
        }

        /// <summary>What is still held, to go in the game save.</summary>
        public byte[] Save()
        {
            var saved = new Dictionary<string, object?>
            {
                ["crew"] = _crew.Save(),
                ["science"] = _science.Save(),
                ["mission"] = _mission.Save(),
                ["heldActiveCrew"] = _heldActiveCrew,
            };
            return new HeldSampleCodec().TryPack(saved, out var packed)
                ? packed!
                : throw new InvalidOperationException("a held row has a value that cannot be saved");
        }

        /// <summary>Takes back what <see cref="Save"/> wrote.</summary>
        public void Load(byte[] bytes)
        {
            var saved = (Dictionary<string, object?>)new HeldSampleCodec().Unpack(bytes)!;
            _crew.Load((List<object?>?)saved["crew"]);
            _science.Load((List<object?>?)saved["science"]);
            _mission.Load((List<object?>?)saved["mission"]);
            _heldActiveCrew = (int)saved["heldActiveCrew"]!;
        }

        private static List<KeyValuePair<string, Dictionary<string, object?>>> Keyed(List<object?> rows, string keyField)
        {
            var keyed = new List<KeyValuePair<string, Dictionary<string, object?>>>(rows.Count);
            foreach (var item in rows)
            {
                if (item is Dictionary<string, object?> row && row[keyField] is string key)
                {
                    keyed.Add(new KeyValuePair<string, Dictionary<string, object?>>(key, row));
                }
            }
            return keyed;
        }

        private static int Active(IEnumerable<object?> rows)
        {
            var count = 0;
            foreach (var item in rows)
            {
                if (item is Dictionary<string, object?> row
                    && row["rosterStatusOrdinal"] is int ordinal
                    && (ordinal == Available || ordinal == Assigned))
                {
                    count++;
                }
            }
            return count;
        }
    }
}
