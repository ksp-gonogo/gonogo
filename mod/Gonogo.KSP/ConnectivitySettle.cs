using System;
using System.Collections.Generic;
using System.Linq;

namespace Gonogo.KSP
{
    /// <summary>
    /// Whether a disconnected reading is still the game's first, unsettled
    /// answer for a craft rather than a loss of contact.
    ///
    /// <para>The first read after a craft comes on screen (a launch, a vessel
    /// switch, a load) precedes the game's first solve of its comms graph and
    /// says disconnected for a moment. A reading is unknown until the craft has
    /// been read connected once or <see cref="WindowSeconds"/> of game time have
    /// passed since it appeared, so nothing is held as out of contact on the
    /// strength of it.</para>
    /// </summary>
    internal sealed class ConnectivitySettle
    {
        internal const double WindowSeconds = 3.0;

        private System.WeakReference? _craft;
        private double _settledAtUt;

        /// <summary>
        /// True while a disconnected reading of <paramref name="craft"/> at
        /// <paramref name="ut"/> is still unknown. A connected reading settles
        /// the craft at once.
        /// </summary>
        internal bool IsUnknown(object craft, double ut, bool connected)
        {
            if (!ReferenceEquals(craft, _craft?.Target))
            {
                _craft = new System.WeakReference(craft);
                _settledAtUt = ut + WindowSeconds;
            }
            if (connected)
            {
                _settledAtUt = double.NegativeInfinity;
                return false;
            }
            return ut < _settledAtUt;
        }
    }

    /// <summary>
    /// A <see cref="ConnectivitySettle"/> for each of many craft, by craft id, for
    /// reads that take them in turn. One memory shared between them would start
    /// every craft's wait again at each read, and none would ever settle.
    /// </summary>
    internal sealed class ConnectivitySettles
    {
        private readonly Dictionary<Guid, ConnectivitySettle> _settles = new Dictionary<Guid, ConnectivitySettle>();

        internal ConnectivitySettle For(Guid craftId)
        {
            if (!_settles.TryGetValue(craftId, out var settle))
            {
                settle = new ConnectivitySettle();
                _settles[craftId] = settle;
            }
            return settle;
        }

        /// <summary>Forgets every craft not in <paramref name="present"/>.</summary>
        internal void KeepOnly(ICollection<Guid> present)
        {
            foreach (var id in _settles.Keys.Where(id => !present.Contains(id)).ToList())
            {
                _settles.Remove(id);
            }
        }
    }
}
