using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using Sitrep.Contract;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// The kerbals outside a craft as a roster fact: who has left it and not
    /// come back aboard, carried in the craft's own state and so heard by each
    /// centre at that craft's delay. It is what <c>eva.crew</c> is made of, and
    /// is never part of a <c>trackingStation.catalog</c> entry on the wire.
    ///
    /// <para>A kerbal whose craft is not known, or is no longer in the game, is
    /// carried in the state of the kerbal's own vessel. A null fact is a
    /// capture that could not say who is outside. It is never a change and
    /// never replaces what was said before.</para>
    /// </summary>
    public static class CraftOutside
    {
        /// <summary>The key of the fact in a craft's roster entry.</summary>
        public const string Fact = "kerbalsOutside";

        private const string Id = "id";
        private const string Parent = "parent";
        private const string Name = "name";
        private const string Near = "near";

        /// <summary>One kerbal a craft's state lists as outside.</summary>
        public readonly struct Kerbal
        {
            public Kerbal(EvaCrewMember member, bool near)
            {
                Member = member;
                NearCraft = near;
            }

            public EvaCrewMember Member { get; }

            /// <summary>Whether the kerbal was within physics range of the craft that lists it, so it is loaded whenever that craft is.</summary>
            public bool NearCraft { get; }
        }

        /// <summary>
        /// Sets the fact on every entry of <paramref name="roster"/>, keyed by
        /// node id: the kerbals the capture places outside that craft, or an
        /// empty list. No entry is touched where the capture does not say who
        /// is outside.
        /// </summary>
        public static void List(KspSnapshot snapshot, IReadOnlyDictionary<string, Dictionary<string, object?>> roster)
        {
            var outside = VesselViewProvider.BuildEvaCrew(snapshot);
            if (outside == null)
            {
                return;
            }
            var near = VesselViewProvider.EvaNearParent(snapshot);
            var lists = new Dictionary<string, List<object?>>(StringComparer.Ordinal);
            foreach (var entry in roster)
            {
                var list = new List<object?>();
                lists[entry.Key] = list;
                entry.Value[Fact] = list;
            }
            foreach (var kerbal in outside.Kerbals)
            {
                List<object?>? ofItsCraft = null;
                if (kerbal.ParentVesselId != null)
                {
                    lists.TryGetValue(CraftStateRecorder.VesselPrefix + kerbal.ParentVesselId, out ofItsCraft);
                }
                var carrier = ofItsCraft;
                if (carrier == null && !lists.TryGetValue(CraftStateRecorder.VesselPrefix + kerbal.KerbalVesselId, out carrier))
                {
                    continue;
                }
                carrier.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    [Id] = kerbal.KerbalVesselId,
                    [Parent] = kerbal.ParentVesselId,
                    [Name] = kerbal.Name,
                    [Near] = ofItsCraft == null || (near.TryGetValue(kerbal.KerbalVesselId!, out var said) ? said : kerbal.Loaded),
                });
            }
        }

        /// <summary>The kerbals <paramref name="entry"/> lists as outside, or null where it says nothing of them.</summary>
        public static IReadOnlyList<Kerbal>? Of(IReadOnlyDictionary<string, object?>? entry)
        {
            if (entry == null || !entry.TryGetValue(Fact, out var fact) || !(fact is IEnumerable listed))
            {
                return null;
            }
            var kerbals = new List<Kerbal>();
            foreach (var item in listed)
            {
                if (item is IDictionary<string, object?> said && said.TryGetValue(Id, out var id) && id is string kerbalId)
                {
                    said.TryGetValue(Parent, out var parent);
                    said.TryGetValue(Name, out var name);
                    kerbals.Add(new Kerbal(
                        new EvaCrewMember { KerbalVesselId = kerbalId, ParentVesselId = parent as string, Name = name as string },
                        said.TryGetValue(Near, out var near) && near is true));
                }
            }
            return kerbals;
        }

        /// <summary>The kerbals outside a craft that the game does not have loaded, or null where the capture does not say who is outside.</summary>
        public static IReadOnlyCollection<string>? OnRails(KspSnapshot snapshot)
        {
            if (VesselViewProvider.BuildEvaKerbals(snapshot) == null)
            {
                return null;
            }
            var ids = new SortedSet<string>(StringComparer.Ordinal);
            foreach (var kerbal in VesselViewProvider.BuildEvaUnloaded(snapshot))
            {
                ids.Add(kerbal.KerbalVesselId!);
            }
            return ids;
        }

        /// <summary>
        /// What the game has loaded as it stands, which is a fact of the craft
        /// tuned in to and known everywhere at once, unlike who is outside.
        /// </summary>
        public sealed class Loaded
        {
            private readonly string? _active;
            private readonly SortedSet<string> _inRange;
            private readonly IReadOnlyCollection<string>? _onRails;

            internal Loaded(string? active, IEnumerable<string> inRange, IReadOnlyCollection<string>? onRails)
            {
                _active = active;
                _inRange = new SortedSet<string>(inRange, StringComparer.Ordinal);
                _onRails = onRails;
                Key = (active ?? "") + "|" + string.Join(",", _inRange) + "|" + (onRails == null ? "?" : string.Join(",", onRails));
            }

            /// <summary>Equal for two looks that had the same things loaded.</summary>
            public string Key { get; }

            /// <summary>
            /// Whether a kerbal a craft's news lists is loaded. A kerbal beside
            /// the craft it left is loaded whenever that craft is, so one the
            /// game has just seen come aboard stays loaded until the news of
            /// that arrives. A kerbal that speaks for itself is loaded unless
            /// the game lists it as not.
            /// </summary>
            internal bool Has(string carrierId, Kerbal kerbal)
            {
                var id = CraftStateRecorder.VesselPrefix + kerbal.Member.KerbalVesselId;
                if (id == _active)
                {
                    return true;
                }
                if (id == carrierId)
                {
                    return _onRails != null && !_onRails.Contains(kerbal.Member.KerbalVesselId!);
                }
                return kerbal.NearCraft && (carrierId == _active || _inRange.Contains(CraftStateRecorder.GuidOf(carrierId)));
            }
        }

        /// <param name="activeCraft">The active craft's node id, or null.</param>
        /// <param name="inRange">The bare guids of the craft loaded beside it.</param>
        /// <param name="onRails">See <see cref="OnRails"/>.</param>
        public static Loaded LoadedNow(string? activeCraft, IEnumerable<string> inRange, IReadOnlyCollection<string>? onRails) =>
            new Loaded(activeCraft, inRange, onRails);

        /// <summary>
        /// The kerbals outside, by what each craft's newest news to have reached
        /// a centre says, or null when none of it says who is outside. A kerbal
        /// two craft list is as the newer of the two has it.
        /// </summary>
        /// <param name="said">The newest state each craft itself sent that has reached the centre.</param>
        /// <param name="ended">Whether the centre knows the craft, by node id, is gone.</param>
        public static EvaCrew? KnownFrom(IEnumerable<CraftState> said, Func<string, bool> ended, Loaded loaded)
        {
            var heard = false;
            var newest = new SortedDictionary<string, (double Ut, EvaCrewMember Member)>(StringComparer.Ordinal);
            foreach (var state in said)
            {
                var kerbals = Of(state.Roster);
                if (kerbals == null)
                {
                    continue;
                }
                heard = true;
                if (!state.Exists || ended(state.Id))
                {
                    continue;
                }
                foreach (var kerbal in kerbals)
                {
                    var id = kerbal.Member.KerbalVesselId!;
                    if (newest.TryGetValue(id, out var other) && other.Ut >= state.CapturedUt)
                    {
                        continue;
                    }
                    kerbal.Member.Loaded = loaded.Has(state.Id, kerbal);
                    newest[id] = (state.CapturedUt, kerbal.Member);
                }
            }
            if (!heard)
            {
                return null;
            }
            var crew = new EvaCrew { Count = newest.Count };
            foreach (var kerbal in newest.Values)
            {
                crew.Kerbals.Add(kerbal.Member);
            }
            return crew;
        }

        /// <summary>Equal for two lists that say the same of the same kerbals.</summary>
        public static string Key(EvaCrew crew)
        {
            var key = new StringBuilder();
            foreach (var kerbal in crew.Kerbals)
            {
                key.Append(kerbal.KerbalVesselId).Append('|').Append(kerbal.ParentVesselId).Append('|')
                    .Append(kerbal.Name).Append('|').Append(kerbal.Loaded).Append('\n');
            }
            return key.ToString();
        }

        /// <summary>Whether two entries list the same kerbals outside, in whatever order. An entry that says nothing of them differs from one that lists nobody.</summary>
        public static bool Same(IReadOnlyDictionary<string, object?> a, IReadOnlyDictionary<string, object?> b)
        {
            var was = Of(a);
            var now = Of(b);
            if (was == null || now == null)
            {
                return was == null && now == null;
            }
            if (was.Count != now.Count)
            {
                return false;
            }
            foreach (var kerbal in now)
            {
                var found = false;
                foreach (var other in was)
                {
                    found |= kerbal.NearCraft == other.NearCraft
                        && kerbal.Member.KerbalVesselId == other.Member.KerbalVesselId
                        && kerbal.Member.ParentVesselId == other.Member.ParentVesselId
                        && kerbal.Member.Name == other.Member.Name;
                }
                if (!found)
                {
                    return false;
                }
            }
            return true;
        }
    }
}
