namespace Sitrep.Host
{
    /// <summary>
    /// The two grids of ground on <c>vessel.landing</c>, about the site and inside the
    /// craft's circle of view, read in turn so that a frame reads rows of one of them
    /// and never of both.
    /// </summary>
    public sealed class LandingGroundSampler
    {
        private bool _viewNext;

        /// <summary>The grid about the predicted site.</summary>
        public LandingSiteSampler Site { get; } = new LandingSiteSampler();

        /// <summary>The grid inside the craft's circle of view.</summary>
        public LandingViewSampler View { get; } = new LandingViewSampler();

        /// <summary>One frame's reading, at most <see cref="LandingHeldGrid.MaxRowsPerFrame"/> rows. Returns the terrain reads made.</summary>
        public int Frame()
        {
            // With both part read they take turns, so a slow game finishes each.
            var view = View.Reading && (_viewNext || !Site.Reading);
            _viewNext = !view;
            return view ? View.Frame() : Site.Frame();
        }
    }
}
