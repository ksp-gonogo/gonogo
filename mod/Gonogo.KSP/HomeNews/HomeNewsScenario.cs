using System;

namespace Gonogo.KSP
{
    /// <summary>
    /// Keeps <see cref="HomeNewsFeed"/>'s ledger in the save, so that a reload
    /// does not show news early, and tells it what the game says about which
    /// craft a change came from.
    /// </summary>
    [KSPScenario(ScenarioCreationOptions.AddToAllGames | ScenarioCreationOptions.AddToAllMissionGames, GameScenes.FLIGHT, GameScenes.SPACECENTER, GameScenes.TRACKSTATION, GameScenes.EDITOR)]
    public sealed class HomeNewsScenario : ScenarioModule
    {
        private const string HeldValue = "held";

        public override void OnAwake()
        {
            base.OnAwake();
            GameEvents.OnScienceRecieved.Add(OnScienceReceived);
            GameEvents.onVesselRecovered.Add(OnVesselRecovered);
        }

        // A game whose save held nothing for this scenario is taken up too
        private void Start() => HomeNewsFeed.Load(HighLogic.CurrentGame, null);

        private void OnDestroy()
        {
            GameEvents.OnScienceRecieved.Remove(OnScienceReceived);
            GameEvents.onVesselRecovered.Remove(OnVesselRecovered);
        }

        public override void OnLoad(ConfigNode node)
        {
            base.OnLoad(node);
            try
            {
                /* A ConfigNode value treats "//" as the start of a comment, so the slash of base64 is written as an underscore. */
                var held = node.GetValue(HeldValue);
                HomeNewsFeed.Load(HighLogic.CurrentGame, held == null ? null : Convert.FromBase64String(held.Replace('_', '/')));
            }
            catch (Exception ex)
            {
                GonogoLog.Error("HomeNewsScenario.OnLoad failed", ex);
                HomeNewsFeed.Load(HighLogic.CurrentGame, null);
            }
        }

        public override void OnSave(ConfigNode node)
        {
            base.OnSave(node);
            try
            {
                if (HomeNewsFeed.Save() is byte[] held)
                {
                    node.AddValue(HeldValue, Convert.ToBase64String(held).Replace('/', '_'));
                }
            }
            catch (Exception ex)
            {
                GonogoLog.Error("HomeNewsScenario.OnSave failed", ex);
            }
        }

        private void OnScienceReceived(float amount, ScienceSubject subject, ProtoVessel vessel, bool reverseEngineered)
        {
            if (subject != null && vessel != null)
            {
                HomeNewsFeed.ScienceFrom(subject.id, vessel.vesselID.ToString());
            }
        }

        private void OnVesselRecovered(ProtoVessel vessel, bool quick)
        {
            if (vessel != null)
            {
                HomeNewsFeed.Recovered(vessel.vesselID.ToString());
            }
        }
    }
}
