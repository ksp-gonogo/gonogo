using System.Collections.Generic;

namespace Sitrep.Host
{
    /// <summary>
    /// Assigns and remembers a stable string id per live reference, the
    /// M3 R3 fix for the maneuver-node id gap flagged by
    /// <c>packages/sitrep-client/src/map-command.ts</c>'s
    /// <c>KNOWN_COMMAND_GAPS</c> comment: no read channel carried a per-node
    /// id, so <c>vessel.maneuver.update</c>/<c>.remove</c> only worked for
    /// nodes created through the command path (tracked in the actuator's own
    /// throwaway <c>Dictionary&lt;string, ManeuverNode&gt;</c>), never a
    /// node the player placed by hand in the map view.
    ///
    /// <para>KSP's own <c>ManeuverNode</c> type has no id field at all
    /// (confirmed via decompile: see <c>Gonogo.KSP.KspHost.BuildManeuverNodes</c>'s
    /// doc comment). <c>Gonogo.KSP.GonogoAddon</c> constructs exactly one
    /// <c>ReferenceIdRegistry&lt;ManeuverNode&gt;</c> and hands the same
    /// instance to both <c>KspHost</c> (read side, stamps an <c>id</c> onto
    /// every <c>vessel.maneuver</c> node) and <c>KspVesselActuator</c> (write
    /// side: resolves <c>update</c>/<c>remove</c>'s <c>nodeId</c> argument
    /// back to a live node). Sharing one instance is what makes a node's id
    /// the same whether it was player-placed or command-created, closing
    /// the round-trip gap, not just adding a cosmetic read-side id that
    /// still can't be sent back into a command.</para>
    ///
    /// <para>Keyed by reference identity, not a derived key
    /// like UT+ordinal: a node's UT changes when it's dragged/updated
    /// (<c>vessel.maneuver.update</c> exists precisely to do that), and its
    /// ordinal position shifts whenever an earlier sibling is added or
    /// removed (the exact O-4 arg-order/index-shift footgun this whole
    /// capture-add exists to avoid reproducing), neither survives the edits
    /// this id exists to survive. The registry holds the
    /// <see cref="Capacity"/> instances used most recently; every sample reads
    /// the live nodes, so the ones forgotten first are long gone.</para>
    ///
    /// <para>Generic and KSP-free on purpose (BCL-only, this assembly's own
    /// invariant, see this project's csproj comment): the type parameter is
    /// only bound to the real KSP <c>ManeuverNode</c> type where
    /// <c>Gonogo.KSP</c> instantiates it, so this class itself is fully
    /// headless-testable with any reference type stand-in.</para>
    /// </summary>
    public sealed class ReferenceIdRegistry<T> where T : class
    {
        /// <summary>The most instances whose ids are remembered at once.</summary>
        public const int Capacity = 256;

        private readonly Sitrep.Contract.IdentityRecencyMap<T, string> _ids = new Sitrep.Contract.IdentityRecencyMap<T, string>(Capacity);

        /// <summary>
        /// Returns the same id for the same instance every time; assigns a
        /// fresh one (a random GUID) the first time a given instance is
        /// seen.
        /// </summary>
        public string GetOrAssign(T item) => _ids.GetOrAdd(item, _ => System.Guid.NewGuid().ToString());

        /// <summary>The id held for <paramref name="item"/>, or <paramref name="id"/> from now on when it has none.</summary>
        public string GetOrAssign(T item, string id) => _ids.GetOrAdd(item, _ => id);

        /// <summary>The id held for <paramref name="item"/>, or null when it has none; none is assigned.</summary>
        public string? IdOf(T item) => _ids.TryGetValue(item, out var id) ? id : null;

        /// <summary>
        /// Finds the live instance among <paramref name="candidates"/> whose
        /// assigned id equals <paramref name="id"/>: the write-side half of
        /// the round-trip: an update/remove command carries only the opaque
        /// id, never a reference, so the actuator re-resolves it against
        /// whatever KSP's live <c>solver.maneuverNodes</c> currently holds.
        /// A candidate this registry has never seen (no entry yet, e.g. a
        /// node created after the last read-side sample) never matches,
        /// same as one that's simply the wrong node -- both fail the same
        /// way, no exception.
        /// </summary>
        public bool TryResolve(string id, IEnumerable<T> candidates, out T? item)
        {
            foreach (var candidate in candidates)
            {
                if (candidate != null && _ids.TryGetValue(candidate, out var existing) && existing == id)
                {
                    item = candidate;
                    return true;
                }
            }
            item = null;
            return false;
        }
    }
}
